import { createHash } from "node:crypto";
import { logChange, type ChangeOp } from "./changes.ts";
import { subjectKey } from "./ids.ts";
import type { ChannelServices } from "./services.ts";
import { catalogProjects, checkSource, seriesMeetings } from "./sources.ts";
import {
  conflict, currentByKey, insertFact, listFacts, listPhases, listSources, optDate, requireChannel, setAside, tx, updateRow, type Row,
} from "./store.ts";
import type { Basis, Channel, ChannelSource, CoverageState, FactKind, Party, Phase, SourceRef } from "./types.ts";

/**
 * Review reads the selected sources and, when the model is available, folds them into facts with refs.
 * Idempotent by subject key: re-review never duplicates, never overwrites locked or owner facts and never resurrects
 * anything set aside. Comparison/historical/obsolete/disputed material never becomes current direction or proof.
 */
const reviewing = new Set<string>();
const NOT_PROOF = new Set(["comparison", "historical", "obsolete", "disputed"]);
const REVIEW_KINDS: readonly FactKind[] = ["objective", "home_run", "direction", "non_goal", "workflow", "stakeholder", "commitment", "dependency", "date", "risk", "question", "idea", "decision", "context", "responsibility"];
const PARTIES: readonly Party[] = ["me", "client", "third_party", "unknown"];
const MAX_UNIT_CHARS = 40_000;

type Unit = { source: ChannelSource; basis: Basis; ref: Omit<SourceRef, "locator">; text: string };
export type Proposed = { kind: FactKind; subject: string; text: string; party: Party | null; dueAt: string | null; locator: string | null; phase: string | null };

function units(services: ChannelServices, s: ChannelSource): Unit[] {
  if (s.kind === "document") {
    let text = "", offset = 0;
    for (let i = 0; i < 6 && text.length < MAX_UNIT_CHARS; i++) {
      const r = services.documents.read(s.ref, { offset, maxChars: 12_000 });
      if (!r) break;
      text += r.text;
      if (r.nextOffset === null) break;
      offset = r.nextOffset;
    }
    const d = services.documents.get(s.ref);
    return text.trim() ? [{ source: s, basis: "document", ref: { kind: "document", ref: s.ref, label: d?.name ?? s.label, at: d?.createdAt ?? null, link: null }, text }] : [];
  }
  if (s.kind === "meeting" || s.kind === "meeting_series") {
    const ids = s.kind === "meeting" ? [s.ref] : seriesMeetings(services, s.ref).slice(0, 8).map((m) => m.recordingId);
    return ids.flatMap((id): Unit[] => {
      const d = services.meetings.detail(id);
      if (!d) return [];
      const items = d.items.length ? d.items : services.meetings.items({ recordingId: id, limit: 100 });
      const at = d.startedAt ?? d.createdAt;
      const lines = [
        `Meeting: ${d.title} (${at.slice(0, 10)})`,
        d.summary ? `Summary: ${d.summary.headline}. ${d.summary.overview}` : null,
        ...(d.summary?.direction ?? []).map((x) => `Direction: ${x}`),
        // Meeting items are evidence, never tasks. Quotes are never sent.
        ...items.slice(0, 60).map((i) => `Observed (${i.kind}${i.strength === "tentative" ? ", tentative" : ""}, said by ${i.speakerRole}${i.dueDate ? `, due ${i.dueDate}` : ""}): ${i.text}`),
      ].filter((x): x is string => !!x);
      let transcript: string | null = null;
      try { transcript = services.meetings.transcript(id); } catch { transcript = null; }
      if (transcript) lines.push(`Transcript (excerpt):\n${transcript.slice(0, 20_000)}`);
      return [{ source: s, basis: "meeting", ref: { kind: "meeting", ref: id, label: `${d.title}, ${at.slice(0, 10)}`, at, link: `#library?rec=${id}` }, text: lines.join("\n") }];
    });
  }
  if (s.kind === "project") {
    const p = catalogProjects(services).get(s.ref);
    let work: ReturnType<ChannelServices["workEvidence"]> = [];
    try { work = services.workEvidence(s.ref); } catch { work = []; }
    const lines = [
      p ? `Project: ${p.name}${p.activity.branch ? ` (branch ${p.activity.branch})` : ""}` : null,
      p?.summary.recentFocus ? `Recent focus: ${p.summary.recentFocus}` : null,
      p?.summary.completed ? `Completed: ${p.summary.completed}` : null,
      p?.summary.unfinished ? `Unfinished: ${p.summary.unfinished}` : null,
      ...(p?.activity.recentCommitSubjects ?? []).slice(0, 15).map((c) => `Commit: ${c}`),
      ...work.slice(0, 20).map((w) => `${w.at.slice(0, 10)} ${w.label}: ${w.text.slice(0, 300)}`),
    ].filter((x): x is string => !!x);
    return lines.length ? [{ source: s, basis: "code", ref: { kind: "project", ref: s.ref, label: p?.name ?? s.label, at: p?.activity.lastCommitAt ?? null, link: null }, text: lines.join("\n") }] : [];
  }
  return [];
}

export function validateProposals(v: unknown): Proposed[] | null {
  if (!v || typeof v !== "object" || !Array.isArray((v as { facts?: unknown }).facts)) return null;
  const out: Proposed[] = [];
  for (const f of (v as { facts: unknown[] }).facts.slice(0, 25)) {
    if (!f || typeof f !== "object") continue;
    const o = f as Record<string, unknown>;
    const kind = REVIEW_KINDS.find((k) => k === o.kind);
    if (!kind || typeof o.subject !== "string" || !o.subject.trim() || o.subject.length > 120 || typeof o.text !== "string" || !o.text.trim() || o.text.length > 600) continue;
    let dueAt: string | null = null;
    try { dueAt = optDate(o.dueAt ?? null, "dueAt"); } catch { dueAt = null; }
    out.push({
      kind, subject: o.subject.trim(), text: o.text.trim(), party: PARTIES.find((p) => p === o.party) ?? null, dueAt,
      locator: typeof o.locator === "string" && o.locator.length <= 80 ? o.locator : null, phase: typeof o.phase === "string" && o.phase.length <= 120 ? o.phase : null,
    });
  }
  return out;
}

function prompt(channel: Channel, phases: Phase[], preferences: string[], u: Unit): { system: string; user: string } {
  const role = u.source.role;
  return {
    system: [
      `You read one source for DAVE, which keeps a consultant's understanding of one engagement ("${channel.name}"). Extract only the few facts that matter.`,
      `Return JSON only: {"facts":[{"kind":"...","subject":"2-6 word stable topic","text":"one plain sentence","party":"me|client|third_party|unknown|null","dueAt":"YYYY-MM-DD or null","locator":"clause, page or time, or null","phase":"phase name or null"}]}`,
      `Kinds: ${REVIEW_KINDS.join(", ")}. objective = what the client hired us to accomplish; home_run = the client's own description of success; stakeholder = who decides or signs off; commitment = an agreed deliverable.`,
      "Rules: at most 25 facts. Never invent. Hedged, proposed or brainstormed items are ideas, not commitments. Meeting observations are evidence, never tasks. \"me\" is the consultant. No quotes longer than 12 words. Use the same subject for the same topic every time.",
      NOT_PROOF.has(role) ? `This source is marked ${role}${u.source.roleNote ? ` ("${u.source.roleNote}")` : ""}: return only context facts; it is never current direction or proof.` : `Source role: ${role}${u.source.roleNote ? ` ("${u.source.roleNote}")` : ""}.`,
      preferences.length ? `The owner's standing preferences (apply them): ${preferences.join(" | ")}` : "",
    ].filter(Boolean).join("\n"),
    user: [`Engagement: ${channel.name}${channel.client ? ` for ${channel.client}` : ""}.`, channel.purpose ? `What belongs here: ${channel.purpose}` : "",
      phases.length ? `Phases: ${phases.map((p) => p.name).join(", ")}` : "", `Source: ${u.ref.label}`, "", u.text.slice(0, MAX_UNIT_CHARS)].filter((x) => x !== "").join("\n"),
  };
}

const sameRef = (a: SourceRef, b: SourceRef) => a.kind === b.kind && a.ref === b.ref && a.locator === b.locator;

/** Folds one proposed fact in. Returns the op, or null when nothing changed (or it must not change). */
export function upsertProposed(services: ChannelServices, channelId: string, p: Proposed, basis: Basis, ref: SourceRef, role: ChannelSource["role"], phases: Phase[], at: string): ChangeOp | null {
  const { db } = services;
  const notProof = NOT_PROOF.has(role);
  const kind: FactKind = notProof ? "context" : p.kind;
  const key = notProof ? subjectKey("context", role, p.subject) : subjectKey(p.kind, p.subject);
  if (setAside(db, channelId, key)) return null;
  const text = notProof ? `(${role}) ${p.text}` : p.text;
  const phaseId = phases.find((ph) => p.phase && ph.name.toLowerCase() === p.phase.toLowerCase())?.id ?? null;
  const cur = currentByKey(db, channelId, key);
  if (!cur) return insertFact(db, channelId, { kind, subjectKey: key, text, basis: kind === "question" ? "open_question" : basis, party: p.party, dueAt: p.dueAt, refs: [{ ...ref, locator: p.locator }], private: false, phaseId }, at).op;
  if (cur.locked || cur.basis === "owner") return null;
  const refs = cur.refs.some((r) => sameRef(r, { ...ref, locator: p.locator })) ? cur.refs : [...cur.refs, { ...ref, locator: p.locator }];
  const op = updateRow(db, "channel_facts", cur.id, { text, party: p.party ?? cur.party, due_at: p.dueAt ?? cur.dueAt, refs_json: JSON.stringify(refs) });
  if (op) db.prepare("UPDATE channel_facts SET updated_at = ? WHERE id = ?").run(at, cur.id);
  return op;
}

export async function review(services: ChannelServices, channelId: string): Promise<{ summary: string }> {
  const { db } = services;
  const channel = requireChannel(db, channelId);
  if (reviewing.has(channelId)) throw conflict("DAVE is already reviewing this channel.");
  reviewing.add(channelId);
  const sources = listSources(db, channelId, false).filter((s) => s.state !== "missing" && s.kind !== "note");
  const before = new Map(sources.map((s) => [s.id, db.prepare("SELECT state, state_detail, checked_at, content_hash FROM channel_sources WHERE id = ?").get(s.id) as Row]));
  const restore = () => { for (const [id, r] of before) db.prepare("UPDATE channel_sources SET state = ?, state_detail = ? WHERE id = ?").run(String(r.state), (r.state_detail as string | null) ?? null, id); };
  try {
    for (const s of sources) db.prepare("UPDATE channel_sources SET state = 'reviewing', state_detail = NULL WHERE id = ?").run(s.id);
    const phases = listPhases(db, channelId);
    const preferences = listFacts(db, channelId).filter((f) => f.kind === "preference").map((f) => f.text);
    const results: { source: ChannelSource; state: CoverageState; detail: string | null; hash: string | null; units: Unit[] }[] = sources.map((s) => {
      const c = checkSource(services, s);
      const us = c.state === "readable" || c.state === "partial" ? units(services, s) : [];
      return { source: s, state: c.state, detail: c.detail, hash: us.length ? createHash("sha256").update(us.map((u) => u.text).join("\n")).digest("hex") : null, units: us };
    });
    const extracted: { unit: Unit; facts: Proposed[] }[] = [];
    let modelNote: string | null = null;
    if (services.model.available()) {
      for (const r of results) for (const u of r.units) {
        const { system, user } = prompt(channel, phases, preferences, u);
        const res = await services.model.json({ operation: "channel-review", system, user, maxOutputBytes: 24_000 }, validateProposals);
        if (res.ok) extracted.push({ unit: u, facts: res.value });
        else modelNote = res.detail;
      }
    } else modelNote = "Connect ChatGPT to let DAVE read sources into facts; coverage is checked and the understanding stays provisional.";
    const at = services.now().toISOString();
    let added = 0;
    const summary = tx(db, () => {
      const ops: ChangeOp[] = [];
      for (const r of results) {
        const prev = before.get(r.source.id) ?? {};
        db.prepare("UPDATE channel_sources SET state = ?, state_detail = ?, checked_at = ?, content_hash = ? WHERE id = ?").run(r.state, r.detail, at, r.hash, r.source.id);
        ops.push({ table: "channel_sources", id: r.source.id, before: { state: String(prev.state ?? "selected"), state_detail: (prev.state_detail as string | null) ?? null, checked_at: (prev.checked_at as string | null) ?? null, content_hash: (prev.content_hash as string | null) ?? null } });
      }
      for (const e of extracted) for (const p of e.facts) {
        const op = upsertProposed(services, channelId, p, e.unit.basis, { ...e.unit.ref, locator: null }, e.unit.source.role, phases, at);
        if (op) { ops.push(op); added++; }
      }
      const read = results.filter((r) => r.state === "readable").length;
      const text = `Reviewed ${results.length} source${results.length === 1 ? "" : "s"}: ${read} readable${added ? `, ${added} fact${added === 1 ? "" : "s"} added or updated` : ", no new facts"}.${modelNote ? ` ${modelNote}` : ""}`;
      if (ops.length) logChange(db, { channelId, kind: "review", summary: text, at, material: added > 0, ops });
      return text;
    });
    return { summary };
  } catch (e) { restore(); throw e; }
  finally { reviewing.delete(channelId); }
}
