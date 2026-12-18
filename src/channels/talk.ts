import { logChange, undoChange, UndoError, type ChangeOp } from "./changes.ts";
import { newId, subjectKey } from "./ids.ts";
import type { ChannelServices } from "./services.ts";
import {
  bad, conflict, currentByKey, getEntry, insertFact, insertRow, listChannels, listFacts, listPhases, notFound, optDate, ownerRef, requireChannel, setAside, tx,
  updateRow, type Row,
} from "./store.ts";
import {
  STAGES, type Channel, type DecisionKind, type Entry, type EntryMedium, type EvidenceResult, type Fact, type FactKind, type FactStatus, type Party, type PhaseStatus,
  type Stage, type UpdateEffect,
} from "./types.ts";
import { understanding } from "./understanding.ts";

/**
 * Talking to a channel. The model interprets the owner's words into a small set of validated ops; code applies them
 * in one logged change so the whole update undoes exactly. Questions and hypotheticals never write. Without the model
 * the words are saved as a private owner note.
 */
const FACT_KINDS: readonly FactKind[] = ["objective", "home_run", "direction", "non_goal", "preference", "commitment", "dependency", "date", "responsibility", "risk", "decision", "idea", "question", "assumption", "note", "context", "workflow", "stakeholder"];
/** Notes, ideas, assumptions and preferences are the owner's private working material unless they say otherwise. */
const PRIVATE_BY_DEFAULT = new Set<FactKind>(["note", "idea", "assumption", "preference"]);
const PARTIES: readonly Party[] = ["me", "client", "third_party", "unknown"];
const SET_STATUSES: readonly FactStatus[] = ["dismissed", "future_phase", "resolved", "retracted"];
const DECISIONS: readonly DecisionKind[] = ["accepted", "accepted_with_exception", "rejected", "deferred", "waived", "scope_change_approved"];
const RESULTS: readonly EvidenceResult[] = ["pass", "fail", "partial", "missing", "info"];
const PHASE_STATUSES: readonly PhaseStatus[] = ["active", "exploratory", "on_hold", "closed"];

export type TalkOp =
  | { op: "add_fact"; kind: FactKind; subject: string; text: string; party: Party | null; dueAt: string | null; private: boolean | null; phaseId: string | null }
  | { op: "update_fact"; factId: string; text: string | null; party: Party | null; dueAt: string | null }
  | { op: "set_fact_status"; factId: string; status: FactStatus; reason: string }
  | { op: "set_party"; factIds: string[]; party: Party }
  | { op: "add_reminder"; kind: "remind" | "quiet"; text: string; factId: string | null; dueAt: string | null; until: string | null; unless: string | null }
  | { op: "add_phase"; name: string; stage: Stage; status: PhaseStatus }
  | { op: "update_phase"; phaseId: string; name: string | null; stage: Stage | null; status: PhaseStatus | null }
  | { op: "record_decision"; kind: DecisionKind; outcomeId: string | null; phaseId: string | null; by: string | null; conditions: string | null }
  | { op: "add_evidence"; outcomeId: string | null; summary: string; result: EvidenceResult };
export type Interpretation = {
  intent: "update" | "question" | "hypothetical";
  reply: string; unchanged: string[]; conflicts: { text: string; why: string }[]; question: string | null; ops: TalkOp[];
};

const s = (v: unknown, max: number): string | null => (typeof v === "string" && v.trim() && v.length <= max ? v.trim() : null);
const pick = <T extends string>(v: unknown, xs: readonly T[]): T | null => xs.find((x) => x === v) ?? null;
const date = (v: unknown): string | null => { try { return optDate(v ?? null, "date"); } catch { return null; } };
const strings = (v: unknown, n: number, max: number): string[] => (Array.isArray(v) ? v.map((x) => s(x, max)).filter((x): x is string => !!x).slice(0, n) : []);

/** Validates the model's reply; invalid ops are dropped one by one, never guessed at. */
export function validateInterpretation(v: unknown): Interpretation | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  const intent = pick(o.intent, ["update", "question", "hypothetical"] as const);
  const reply = s(o.reply, 1200);
  if (!intent || !reply) return null;
  const ops: TalkOp[] = [];
  for (const raw of Array.isArray(o.ops) ? o.ops.slice(0, 20) : []) {
    if (!raw || typeof raw !== "object") continue;
    const r = raw as Record<string, unknown>;
    const party = pick(r.party, PARTIES);
    switch (r.op) {
      case "add_fact": {
        const kind = pick(r.kind, FACT_KINDS), subject = s(r.subject, 120), text = s(r.text, 2000);
        if (kind && subject && text) ops.push({ op: "add_fact", kind, subject, text, party, dueAt: date(r.dueAt), private: typeof r.private === "boolean" ? r.private : null, phaseId: s(r.phaseId, 40) });
        break;
      }
      case "update_fact": {
        const factId = s(r.factId, 40);
        if (factId) ops.push({ op: "update_fact", factId, text: s(r.text, 2000), party, dueAt: date(r.dueAt) });
        break;
      }
      case "set_fact_status": {
        const factId = s(r.factId, 40), status = pick(r.status, SET_STATUSES), reason = s(r.reason, 500);
        if (factId && status && reason) ops.push({ op: "set_fact_status", factId, status, reason });
        break;
      }
      case "set_party": {
        const factIds = strings(r.factIds, 30, 40);
        if (factIds.length && party) ops.push({ op: "set_party", factIds, party });
        break;
      }
      case "add_reminder": {
        const kind = pick(r.kind, ["remind", "quiet"] as const), text = s(r.text, 1000);
        if (kind && text) ops.push({ op: "add_reminder", kind, text, factId: s(r.factId, 40), dueAt: date(r.dueAt), until: s(r.until, 300), unless: s(r.unless, 300) });
        break;
      }
      case "add_phase": {
        const name = s(r.name, 120), stage = pick(r.stage, STAGES);
        if (name && stage) ops.push({ op: "add_phase", name, stage, status: pick(r.status, PHASE_STATUSES) ?? "active" });
        break;
      }
      case "update_phase": {
        const phaseId = s(r.phaseId, 40);
        if (phaseId) ops.push({ op: "update_phase", phaseId, name: s(r.name, 120), stage: pick(r.stage, STAGES), status: pick(r.status, PHASE_STATUSES) });
        break;
      }
      case "record_decision": {
        const kind = pick(r.kind, DECISIONS);
        if (kind) ops.push({ op: "record_decision", kind, outcomeId: s(r.outcomeId, 40), phaseId: s(r.phaseId, 40), by: s(r.by, 200), conditions: s(r.conditions, 1000) });
        break;
      }
      case "add_evidence": {
        const summary = s(r.summary, 2000), result = pick(r.result, RESULTS);
        if (summary && result) ops.push({ op: "add_evidence", outcomeId: s(r.outcomeId, 40), summary, result });
        break;
      }
    }
  }
  const conflicts = (Array.isArray(o.conflicts) ? o.conflicts : []).flatMap((c) => {
    const t = c && typeof c === "object" ? s((c as Row).text, 500) : null, w = c && typeof c === "object" ? s((c as Row).why, 500) : null;
    return t && w ? [{ text: t, why: w }] : [];
  }).slice(0, 5);
  return { intent, reply, unchanged: strings(o.unchanged, 8, 300), conflicts, question: s(o.question, 400), ops: intent === "update" ? ops : [] };
}

const SYSTEM = `You are DAVE, keeping a consultant's ("me") understanding of ONE engagement. Interpret what the owner just said into a few validated operations.
Return JSON only:
{"intent":"update|question|hypothetical","reply":"one short paragraph, plain words: what changed, what stayed, any conflict","unchanged":["..."],"conflicts":[{"text":"...","why":"why it matters"}],"question":"at most one question or null","ops":[...]}
Ops (use ids exactly as listed; never invent ids):
- {"op":"add_fact","kind":"objective|home_run|direction|non_goal|preference|commitment|dependency|date|responsibility|risk|decision|idea|question|assumption|note|context|workflow|stakeholder","subject":"2-6 word stable topic","text":"one sentence","party":"me|client|third_party|unknown|null","dueAt":"YYYY-MM-DD|null","private":true|false|null,"phaseId":"id|null"}
- {"op":"update_fact","factId":"cf-...","text":"...|null","party":"...|null","dueAt":"YYYY-MM-DD|null"}
- {"op":"set_fact_status","factId":"cf-...","status":"dismissed|future_phase|resolved|retracted","reason":"the owner's reason"}
- {"op":"set_party","factIds":["cf-..."],"party":"me|client|third_party|unknown"}  (correct responsibility everywhere it appears)
- {"op":"add_reminder","kind":"remind|quiet","text":"...","factId":"cf-...|null","dueAt":"YYYY-MM-DD|null","until":"until what|null","unless":"exception|null"}
- {"op":"add_phase","name":"...","stage":"discovery|scoping|proposal|delivery|acceptance|maintenance|expansion|internal","status":"active|exploratory|on_hold|closed"}
- {"op":"update_phase","phaseId":"cp-...","name":"...|null","stage":"...|null","status":"...|null"}
- {"op":"record_decision","kind":"accepted|accepted_with_exception|rejected|deferred|waived|scope_change_approved","outcomeId":"co-...|null","phaseId":"cp-...|null","by":"who|null","conditions":"...|null"}  (the owner's account of a client decision)
- {"op":"add_evidence","outcomeId":"co-...|null","summary":"...","result":"pass|fail|partial|missing|info"}  (the owner's report of what was observed)
Rules:
- A question ("what would we lose", "catch me up") or a hypothetical ("just thinking out loud", "what if") is intent question/hypothetical with NO ops.
- Personal thoughts stay ideas (kind idea), never commitments. "Basically done" does not settle an open discrepancy.
- A crossed-off or dropped item keeps WHY: dismissed (the owner set it aside) is different from a client-approved scope change (also record_decision scope_change_approved).
- "I told them yes": record the owner's account (record_decision or a decision fact); if several changes were discussed and it is unclear what "yes" covers, ask that as the question.
- A meeting moving does not move a contractual deadline. Keep who owns what (party) and dependencies separate.
- "Don't raise it again until X, unless Y": add_reminder kind quiet with until and unless.
- Standing preferences ("always treat dashboard ideas as future phase") are kind preference. If a statement conflicts with a listed preference or a document-based fact, add a conflict instead of silently overriding.
- Owner notes default private. Ask at most one question, only when an ambiguity would change something consequential. Never quote more than 12 words.`;

function context(services: ChannelServices, channel: Channel): string {
  const { db } = services;
  const facts = listFacts(db, channel.id, true).filter((f) => f.status === "current" || f.status === "dismissed" || f.status === "future_phase").slice(-120);
  const outcomes = db.prepare("SELECT id, label, promise, basis FROM channel_outcomes WHERE channel_id = ? AND status = 'current' ORDER BY position LIMIT 40").all(channel.id) as Row[];
  return [
    `Today: ${services.now().toISOString().slice(0, 10)}`,
    `Channel: ${channel.name}${channel.client ? ` (client: ${channel.client})` : ""}${channel.kind === "internal" ? " (internal product)" : ""}`,
    channel.purpose ? `What belongs here: ${channel.purpose}` : "",
    `Phases: ${listPhases(db, channel.id).map((p) => `${p.id} ${p.name} [${p.stage}, ${p.status}]`).join("; ") || "none"}`,
    "Facts:",
    ...facts.map((f) => `${f.id} [${f.kind}${f.status !== "current" ? `, ${f.status}` : ""}, ${f.basis}${f.party ? `, ${f.party}` : ""}${f.dueAt ? `, due ${f.dueAt.slice(0, 10)}` : ""}${f.locked ? ", owner-corrected" : ""}] ${f.text.slice(0, 300)}`),
    "Agreed outcomes:",
    ...outcomes.map((o) => `${String(o.id)} [${String(o.basis)}] ${o.label ? `${String(o.label)} ` : ""}${String(o.promise).slice(0, 200)}`),
  ].filter((x) => x !== "").join("\n");
}

type Applied = { ops: ChangeOp[]; changed: string[]; conflicts: { text: string; why: string }[] };
const STOP = new Set(["about", "always", "phase", "future", "treat", "ideas", "should", "there", "their", "which", "would", "these", "those", "never"]);
const words = (t: string) => new Set(t.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 5 && !STOP.has(w)));

/** Applies validated ops. Ids that are not this channel's are ignored, so nothing crosses channels. */
function applyOps(services: ChannelServices, channel: Channel, entry: Entry, ops: TalkOp[], at: string): Applied {
  const { db } = services;
  const out: Applied = { ops: [], changed: [], conflicts: [] };
  const ref = ownerRef(entry.id, entry.medium, at);
  const facts = new Map(listFacts(db, channel.id, true).map((f) => [f.id, f]));
  const phases = new Set(listPhases(db, channel.id).map((p) => p.id));
  const outcome = (id: string | null) => (id && db.prepare("SELECT 1 FROM channel_outcomes WHERE id = ? AND channel_id = ?").get(id, channel.id) ? id : null);
  const preferences = [...facts.values()].filter((f) => f.kind === "preference" && f.status === "current");
  const push = (op: ChangeOp | null, what: string) => { if (op) { out.ops.push(op); out.changed.push(what); } };
  const touch = (id: string) => db.prepare("UPDATE channel_facts SET updated_at = ?, entry_id = ? WHERE id = ?").run(at, entry.id, id);
  for (const op of ops) {
    if (op.op === "add_fact") {
      const key = subjectKey(op.kind, op.subject);
      const phaseId = op.phaseId && phases.has(op.phaseId) ? op.phaseId : null;
      const priv = op.private ?? PRIVATE_BY_DEFAULT.has(op.kind);
      const cur = currentByKey(db, channel.id, key);
      if (op.kind === "commitment") for (const p of preferences) {
        const shared = [...words(op.text)].filter((w) => words(p.text).has(w));
        if (shared.length && /future|later|not now|never/i.test(p.text)) out.conflicts.push({ text: op.text, why: `Your standing preference says: ${p.text}` });
      }
      if (cur && cur.basis !== "owner") {
        // Independent evidence and the owner's account are both kept; the difference is shown.
        if (cur.text.trim().toLowerCase() !== op.text.trim().toLowerCase()) out.conflicts.push({ text: op.text, why: `${cur.refs[0]?.label ?? "A source"} says: ${cur.text}` });
        const ownKey = subjectKey(key, "owner");
        const mine = currentByKey(db, channel.id, ownKey);
        if (mine) { push(updateRow(db, "channel_facts", mine.id, { text: op.text, party: op.party ?? mine.party, due_at: op.dueAt ?? mine.dueAt }), `Updated: ${op.text}`); touch(mine.id); }
        else push(insertFact(db, channel.id, { kind: op.kind, subjectKey: ownKey, text: op.text, basis: "owner", party: op.party, dueAt: op.dueAt, private: priv, refs: [ref], entryId: entry.id, phaseId, locked: true }, at).op, `Noted: ${op.text}`);
      } else if (cur) {
        push(updateRow(db, "channel_facts", cur.id, { status: "superseded" }), `Replaced: ${cur.text}`);
        const n = insertFact(db, channel.id, { kind: op.kind, subjectKey: key, text: op.text, basis: "owner", party: op.party ?? cur.party, dueAt: op.dueAt, private: priv, refs: [ref], entryId: entry.id, phaseId: phaseId ?? cur.phaseId, locked: true }, at);
        db.prepare("UPDATE channel_facts SET supersedes_id = ? WHERE id = ?").run(cur.id, n.id);
        push(n.op, `Now: ${op.text}`);
      } else {
        // The owner may bring back something they set aside; review never would.
        const was = setAside(db, channel.id, key);
        push(insertFact(db, channel.id, { kind: op.kind, subjectKey: key, text: op.text, basis: op.kind === "question" ? "open_question" : "owner", party: op.party, dueAt: op.dueAt, private: priv, refs: [ref], entryId: entry.id, phaseId, locked: true }, at).op,
          `${was ? "Back on the table" : op.kind === "idea" ? "Kept as an idea" : op.kind === "preference" ? "Standing preference" : "Noted"}: ${op.text}`);
      }
    } else if (op.op === "update_fact") {
      const f = facts.get(op.factId);
      if (!f || f.status !== "current") continue;
      push(updateRow(db, "channel_facts", f.id, { ...(op.text ? { text: op.text } : {}), ...(op.party ? { party: op.party } : {}), ...(op.dueAt ? { due_at: op.dueAt } : {}), locked: 1 }), `Corrected: ${op.text ?? f.text}`);
      touch(f.id);
    } else if (op.op === "set_fact_status") {
      const f = facts.get(op.factId);
      if (!f || f.status === op.status) continue;
      push(updateRow(db, "channel_facts", f.id, { status: op.status, status_reason: op.reason, locked: 1 }), `${{ dismissed: "Set aside", future_phase: "Kept for a future phase", resolved: "Resolved", retracted: "Withdrawn", current: "Current", superseded: "Replaced" }[op.status]}: ${f.text} (${op.reason})`);
      touch(f.id);
    } else if (op.op === "set_party") {
      for (const id of op.factIds) {
        const f = facts.get(id);
        if (!f || f.status !== "current") continue;
        push(updateRow(db, "channel_facts", f.id, { party: op.party, locked: 1 }), `${f.text}: now with ${op.party === "me" ? "you" : op.party.replace("_", " ")}`);
        touch(f.id);
      }
    } else if (op.op === "add_reminder") {
      const factId = op.factId && facts.has(op.factId) ? op.factId : null;
      push(insertRow(db, "channel_reminders", { id: newId("reminder"), channel_id: channel.id, kind: op.kind, text: op.text, fact_id: factId, due_at: op.dueAt, until_text: op.until, unless_text: op.unless, state: "active", created_at: at, acknowledged_at: null }),
        op.kind === "quiet" ? `Quiet${op.until ? ` until ${op.until}` : ""}${op.unless ? `, unless ${op.unless}` : ""}: ${op.text}` : `Reminder: ${op.text}`);
    } else if (op.op === "add_phase") {
      const max = db.prepare("SELECT MAX(position) AS m FROM channel_phases WHERE channel_id = ?").get(channel.id) as { m: number | null };
      push(insertRow(db, "channel_phases", { id: newId("phase"), channel_id: channel.id, name: op.name, stage: op.stage, status: op.status, position: (max.m ?? -1) + 1, created_at: at, updated_at: at }), `Phase: ${op.name}`);
    } else if (op.op === "update_phase") {
      if (!phases.has(op.phaseId)) continue;
      push(updateRow(db, "channel_phases", op.phaseId, { ...(op.name ? { name: op.name } : {}), ...(op.stage ? { stage: op.stage } : {}), ...(op.status ? { status: op.status } : {}) }), `Phase updated${op.status ? `: ${op.status.replace("_", " ")}` : ""}`);
    } else if (op.op === "record_decision") {
      push(insertRow(db, "channel_decisions", {
        id: newId("decision"), channel_id: channel.id, outcome_id: outcome(op.outcomeId), phase_id: op.phaseId && phases.has(op.phaseId) ? op.phaseId : null, kind: op.kind,
        by_whom: op.by, at, conditions: op.conditions, basis: "owner_account", refs_json: JSON.stringify([ref]), created_at: at, undone_at: null,
      }), `Your account: ${op.kind.replace(/_/g, " ")}${op.by ? ` by ${op.by}` : ""}${op.conditions ? ` (${op.conditions})` : ""}`);
    } else if (op.op === "add_evidence") {
      push(insertRow(db, "channel_evidence", {
        id: newId("evidence"), channel_id: channel.id, outcome_id: outcome(op.outcomeId), kind: "owner_report", summary: op.summary, result: op.result, observed_at: at,
        version: null, environment: null, applies_to_agreed: null, mismatch_why: null, refs_json: JSON.stringify([ref]), dedupe_key: null, created_at: at, superseded_at: null,
      }), `Your report (${op.result}): ${op.summary}`);
    }
  }
  return out;
}

function saveEntry(services: ChannelServices, e: Entry): void {
  services.db.prepare(`INSERT INTO channel_entries (id, channel_id, text, medium, document_id, state, effect_json, created_at) VALUES (?,?,?,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET channel_id = excluded.channel_id, state = excluded.state, effect_json = excluded.effect_json`)
    .run(e.id, e.channelId, e.text, e.medium, e.documentId, e.state, e.effect ? JSON.stringify(e.effect) : null, e.createdAt);
}

/** Interprets and applies one entry in one channel. The entry row is written in the same transaction as its change. */
async function applyEntry(services: ChannelServices, channel: Channel, entry: Entry): Promise<{ entry: Entry; effect: UpdateEffect }> {
  const { db } = services;
  const res = services.model.available()
    ? await services.model.json({ operation: "channel-talk", system: SYSTEM, user: `${context(services, channel)}\n\nThe owner says:\n${entry.text}`, maxOutputBytes: 16_000, timeoutMs: 60_000 }, validateInterpretation)
    : null;
  const at = services.now().toISOString();
  const result = tx(db, () => {
    let effect: UpdateEffect;
    let state: Entry["state"];
    if (!res || !res.ok) {
      const f = insertFact(db, channel.id, { kind: "note", subjectKey: subjectKey("note", entry.id), text: entry.text.slice(0, 4000), basis: "owner", private: true, refs: [ownerRef(entry.id, entry.medium, at)], entryId: entry.id }, at);
      const changeId = logChange(db, { channelId: channel.id, kind: "fact", summary: `Saved your note: ${entry.text.slice(0, 120)}`, at, entryId: entry.id, ops: [f.op] });
      state = "saved";
      effect = {
        reply: `Saved your words to ${channel.name} as a private note. ${res ? "DAVE could not interpret them just now" : "Connect ChatGPT in Settings so DAVE can interpret updates"}; nothing else changed.`,
        changed: ["Saved as a private note"], unchanged: [], conflicts: [], question: null, changeIds: [changeId], provisional: true, interpreted: false,
      };
    } else {
      const i = res.value;
      const applied = applyOps(services, channel, entry, i.ops, at);
      const changeIds = applied.ops.length ? [logChange(db, { channelId: channel.id, kind: "fact", summary: applied.changed.slice(0, 3).join("; ").slice(0, 900) || "Update", at, entryId: entry.id, ops: applied.ops })] : [];
      state = changeIds.length ? "applied" : "asked";
      effect = {
        reply: i.reply, changed: applied.changed, unchanged: i.unchanged,
        conflicts: [...i.conflicts, ...applied.conflicts.filter((c) => !i.conflicts.some((x) => x.text === c.text))].slice(0, 5),
        question: i.question, changeIds, provisional: false, interpreted: true,
      };
    }
    const done: Entry = { ...entry, channelId: channel.id, state, effect };
    saveEntry(services, done);
    return done;
  });
  const u = understanding(services, channel, { persist: false });
  const effect = { ...(result.effect as UpdateEffect), provisional: u.provisional };
  services.db.prepare("UPDATE channel_entries SET effect_json = ? WHERE id = ?").run(JSON.stringify(effect), result.id);
  return { entry: { ...result, effect }, effect };
}

export function newEntry(services: ChannelServices, input: { text: string; medium: EntryMedium; documentId: string | null }): Entry {
  return { id: newId("entry"), channelId: null, text: input.text, medium: input.medium, documentId: input.documentId, state: "needs_channel", createdAt: services.now().toISOString(), effect: null };
}

/** Talk inside a known channel. */
export async function talkInChannel(services: ChannelServices, channelId: string, input: { text: string; medium: EntryMedium; documentId: string | null }) {
  const channel = requireChannel(services.db, channelId);
  if (channel.state === "archived") throw conflict("That channel is archived. Restore it first.");
  return applyEntry(services, channel, newEntry(services, input));
}

const escape = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const named = (text: string, name: string | null) => !!name && name.trim().length >= 2 && new RegExp(`(^|[^\\p{L}\\p{N}])${escape(name.trim())}($|[^\\p{L}\\p{N}])`, "iu").test(text);

/** Which channels the words name (channel name or client, whole words). Never guesses from recent activity. */
export function namedChannels(services: ChannelServices, text: string): { channel: Channel; why: string }[] {
  return listChannels(services.db).flatMap((c) => named(text, c.name) ? [{ channel: c, why: `You said "${c.name}".` }] : named(text, c.client) ? [{ channel: c, why: `You mentioned ${c.client}.` }] : []);
}

export async function talk(services: ChannelServices, input: { text: string; medium: EntryMedium; documentId: string | null; channelId: string | null }) {
  if (input.channelId) return { needsChannel: false as const, ...(await talkInChannel(services, input.channelId, input)), channelId: input.channelId };
  const hits = namedChannels(services, input.text);
  const only = hits.length === 1 ? hits[0] : undefined;
  if (only && only.channel.state !== "archived") {
    const r = await applyEntry(services, only.channel, newEntry(services, input));
    return { needsChannel: false as const, ...r, channelId: only.channel.id, effect: { ...r.effect, reply: `For ${only.channel.name}: ${r.effect.reply}` } };
  }
  const entry = newEntry(services, input);
  saveEntry(services, entry);
  const candidates = (hits.length ? hits : listChannels(services.db).map((c) => ({ channel: c, why: "One of your channels." })))
    .map((h) => ({ channelId: h.channel.id, name: h.channel.name, why: h.why }));
  return { needsChannel: true as const, entry, candidates };
}

/** Undoes everything an entry changed in its channel. */
export function undoEntry(services: ChannelServices, entry: Entry): number {
  if (!entry.channelId || !entry.effect) return 0;
  const at = services.now().toISOString();
  let skipped = 0;
  for (const id of entry.effect.changeIds) {
    try { skipped += undoChange(services.db, entry.channelId, id, at).skipped; }
    catch (e) { if (!(e instanceof UndoError && e.code === "already_undone")) throw e; }
  }
  return skipped;
}

/** Attribute an entry to a channel. If it was applied elsewhere, undo it there first; nothing is copied across. */
export async function assign(services: ChannelServices, entryId: string, channelId: string) {
  const entry = getEntry(services.db, entryId);
  if (!entry) throw notFound("Unknown entry");
  const channel = requireChannel(services.db, channelId);
  if (channel.state === "archived") throw conflict("That channel is archived. Restore it first.");
  if (entry.channelId === channelId && entry.state !== "needs_channel" && entry.state !== "undone") throw conflict(`That is already in ${channel.name}.`);
  let undone: string | null = null;
  if (entry.channelId && entry.channelId !== channelId && (entry.state === "applied" || entry.state === "saved")) {
    tx(services.db, () => {
      undoEntry(services, entry);
      services.db.prepare("UPDATE channel_entries SET state = 'undone' WHERE id = ?").run(entry.id);
    });
    undone = requireChannel(services.db, entry.channelId).name;
  }
  const fresh: Entry = { ...entry, channelId: null, state: "needs_channel", effect: null };
  const r = await applyEntry(services, channel, fresh);
  const effect = undone ? { ...r.effect, reply: `Removed it from ${undone}. ${r.effect.reply}` } : r.effect;
  if (undone) services.db.prepare("UPDATE channel_entries SET effect_json = ? WHERE id = ?").run(JSON.stringify(effect), entry.id);
  return { entry: { ...r.entry, effect }, effect, channelId };
}

/** Undo the latest update the owner made in a channel (voice "undo that"). */
export function undoLastEntry(services: ChannelServices, channelId: string): Entry | null {
  const row = services.db.prepare("SELECT id FROM channel_entries WHERE channel_id = ? AND state IN ('applied','saved') ORDER BY created_at DESC, rowid DESC LIMIT 1").get(channelId) as Row | undefined;
  const entry = row ? getEntry(services.db, String(row.id)) : null;
  if (!entry) return null;
  tx(services.db, () => {
    undoEntry(services, entry);
    services.db.prepare("UPDATE channel_entries SET state = 'undone' WHERE id = ?").run(entry.id);
  });
  return getEntry(services.db, entry.id);
}

export function parseTalk(o: Record<string, unknown>): { text: string; medium: EntryMedium; documentId: string | null } {
  if (typeof o.text !== "string" || !o.text.trim() || o.text.length > 20_000) throw bad("Say something first");
  const medium = o.medium === undefined ? "text" : pick(o.medium, ["text", "voice", "photo", "paste"] as const);
  if (!medium) throw bad("Invalid medium");
  const documentId = o.documentId === undefined || o.documentId === null ? null : typeof o.documentId === "string" && /^[a-f0-9]{16}$/.test(o.documentId) ? o.documentId : undefined;
  if (documentId === undefined) throw bad("Invalid document");
  return { text: o.text.trim(), medium, documentId };
}
