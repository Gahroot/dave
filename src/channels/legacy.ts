import { logChange, type ChangeOp } from "./changes.ts";
import { newId, subjectKey } from "./ids.ts";
import type { ChannelServices } from "./services.ts";
import { bad, currentByKey, insertFact, insertRow, listSources, requireChannel, setAside, tx, type Row } from "./store.ts";
import type { FactKind, LegacyCandidate, LegacyPreview, SourceRef } from "./types.ts";

/**
 * Bringing the old account forward for a channel's selected projects. Only what the owner confirmed is offered:
 * direction notes, confirmed intel items and finish lines, user-confirmed meeting commitments and user dismissals.
 * Inferred tasks are never offered as obligations. Import is idempotent and one undoable change.
 */
type Plan = LegacyCandidate & {
  apply: { table: "fact"; kind: FactKind; status: "current" | "dismissed"; reason: string | null; private: boolean; party: string | null; dueAt: string | null; ref: SourceRef }
  | { table: "outcome"; ref: SourceRef };
};
const ITEM_FACT: Record<string, FactKind> = { commitment: "commitment", blocker: "risk", decision: "decision", exclusion: "non_goal", requirement: "commitment", milestone: "date" };
const safe = (services: ChannelServices, sql: string, args: string[]): Row[] => { try { return services.db.prepare(sql).all(...args) as Row[]; } catch { return []; } };
const str = (v: unknown) => (v === null || v === undefined ? null : String(v));
const legacyRef = (ref: string, label: string, at: string | null): SourceRef => ({ kind: "legacy", ref, locator: null, label, at, link: null });

function plans(services: ChannelServices, channelId: string): Plan[] {
  const projects = listSources(services.db, channelId, false).filter((s) => s.kind === "project").map((s) => s.ref);
  if (!projects.length) return [];
  const inList = projects.map(() => "?").join(",");
  const out: Plan[] = [];
  for (const r of safe(services, `SELECT n.id, n.text, n.created_at, p.name FROM direction_notes n LEFT JOIN projects p ON p.id = n.project_id WHERE n.project_id IN (${inList}) ORDER BY n.created_at`, projects)) {
    out.push({ key: `dn:${String(r.id)}`, kind: "direction_note", text: String(r.text), projectName: str(r.name), at: str(r.created_at), becomes: "Private note",
      apply: { table: "fact", kind: "note", status: "current", reason: null, private: true, party: null, dueAt: null, ref: legacyRef(String(r.id), "Your earlier note", str(r.created_at)) } });
  }
  for (const r of safe(services, `SELECT o.project_id, o.desired_outcome, o.acceptance_json, o.updated_at, p.name FROM intel_outcomes o LEFT JOIN projects p ON p.id = o.project_id WHERE o.basis = 'confirmed' AND o.project_id IN (${inList})`, projects)) {
    const pid = String(r.project_id);
    out.push({ key: `io:${pid}`, kind: "outcome", text: String(r.desired_outcome), projectName: str(r.name), at: str(r.updated_at), becomes: "Objective (your confirmed finish line)",
      apply: { table: "fact", kind: "objective", status: "current", reason: null, private: false, party: null, dueAt: null, ref: legacyRef(pid, "Your confirmed finish line", str(r.updated_at)) } });
    let criteria: unknown = [];
    try { criteria = JSON.parse(String(r.acceptance_json)); } catch { criteria = []; }
    (Array.isArray(criteria) ? criteria : []).filter((c): c is string => typeof c === "string" && !!c.trim()).forEach((c, i) => out.push({
      key: `ioa:${pid}:${i}`, kind: "outcome", text: c, projectName: str(r.name), at: str(r.updated_at), becomes: "Outcome on your account (from your finish line)",
      apply: { table: "outcome", ref: legacyRef(pid, "Your confirmed finish line", str(r.updated_at)) },
    }));
  }
  for (const r of safe(services, `SELECT i.id, i.kind, i.title, i.status, i.owner, i.due_date, i.lane, i.updated_at, p.name FROM intel_items i LEFT JOIN projects p ON p.id = i.project_id
    WHERE i.basis = 'confirmed' AND i.project_id IN (${inList}) ORDER BY i.created_at`, projects)) {
    const dropped = r.status === "dropped" || r.status === "obsolete";
    if (r.status === "done" && r.kind !== "decision") continue;
    const kind = ITEM_FACT[String(r.kind)] ?? "note";
    const ref = legacyRef(String(r.id), "Your confirmed item", str(r.updated_at));
    if (dropped) out.push({ key: `ii:${String(r.id)}`, kind: "dismissal", text: String(r.title), projectName: str(r.name), at: str(r.updated_at), becomes: "Set aside (kept so it never comes back)",
      apply: { table: "fact", kind, status: "dismissed", reason: "You dropped this before.", private: true, party: str(r.owner), dueAt: null, ref } });
    else if ((r.kind === "requirement" || r.kind === "milestone") && r.lane !== "extra" && r.lane !== "phase2") out.push({ key: `ii:${String(r.id)}`, kind: "confirmed_item", text: String(r.title), projectName: str(r.name), at: str(r.updated_at), becomes: "Outcome on your account (from your finish line)", apply: { table: "outcome", ref } });
    else out.push({ key: `ii:${String(r.id)}`, kind: r.kind === "decision" ? "decision" : "confirmed_item", text: String(r.title), projectName: str(r.name), at: str(r.updated_at),
      becomes: r.kind === "decision" ? "Decision (your account)" : r.lane === "phase2" ? "Idea for a future phase" : `${kind.replace("_", " ")} (your account)`,
      apply: { table: "fact", kind: r.lane === "phase2" || r.lane === "extra" ? "idea" : kind, status: "current", reason: null, private: false, party: str(r.owner), dueAt: str(r.due_date), ref } });
  }
  for (const r of safe(services, `SELECT i.id, i.recording_id, i.text, i.status, i.status_source, i.strength_source, i.speaker_role, i.due_date, i.created_at, m.title, p.name FROM meeting_items i
    JOIN meetings m ON m.recording_id = i.recording_id LEFT JOIN projects p ON p.id = i.project_id
    WHERE i.project_id IN (${inList}) AND i.kind = 'commitment' AND (i.status_source = 'user' OR i.strength_source = 'user') ORDER BY i.created_at`, projects)) {
    const ref: SourceRef = { kind: "legacy", ref: String(r.id), locator: null, label: `${String(r.title)} (meeting)`, at: str(r.created_at), link: `#library?rec=${String(r.recording_id)}` };
    if (r.status === "dropped" && r.status_source === "user") out.push({ key: `mi:${String(r.id)}`, kind: "dismissal", text: String(r.text), projectName: str(r.name), at: str(r.created_at), becomes: "Set aside (kept so it never comes back)",
      apply: { table: "fact", kind: "commitment", status: "dismissed", reason: "You dropped this meeting promise before.", private: true, party: null, dueAt: null, ref } });
    else if (r.status !== "done" && r.status !== "dropped") out.push({ key: `mi:${String(r.id)}`, kind: "meeting_commitment", text: String(r.text), projectName: str(r.name), at: str(r.created_at), becomes: "Commitment (you confirmed it from a meeting)",
      apply: { table: "fact", kind: "commitment", status: "current", reason: null, private: false, party: r.speaker_role === "client" ? "client" : r.speaker_role === "me" ? "me" : "unknown", dueAt: str(r.due_date), ref } });
  }
  return out;
}

/** Imports that still have a live target; an undone import may be brought forward again. */
function imported(services: ChannelServices, channelId: string): Set<string> {
  const rows = services.db.prepare(`SELECT l.legacy_key FROM channel_legacy_imports l WHERE l.channel_id = ? AND (
    EXISTS (SELECT 1 FROM channel_facts f WHERE f.id = l.target_id AND f.status != 'retracted') OR EXISTS (SELECT 1 FROM channel_outcomes o WHERE o.id = l.target_id AND o.status != 'removed'))`).all(channelId) as Row[];
  return new Set(rows.map((r) => String(r.legacy_key)));
}

export function legacyPreview(services: ChannelServices, channelId: string): LegacyPreview {
  requireChannel(services.db, channelId);
  const done = imported(services, channelId);
  const candidates = plans(services, channelId).filter((p) => !done.has(p.key)).map(({ apply: _apply, ...c }) => c);
  const projects = listSources(services.db, channelId, false).filter((s) => s.kind === "project").length;
  return {
    channelId, candidates,
    note: !projects ? "Select the projects this channel follows to see what you recorded about them before."
      : "Only what you confirmed before is offered. Inferred tasks are not brought forward as obligations. Nothing changes until you choose.",
  };
}

export function importLegacy(services: ChannelServices, channelId: string, keys: string[]): number {
  const { db } = services;
  requireChannel(db, channelId);
  const all = new Map(plans(services, channelId).map((p) => [p.key, p]));
  if (keys.some((k) => !all.has(k))) throw bad("Unknown record");
  const done = imported(services, channelId);
  const chosen = keys.filter((k) => !done.has(k)).map((k) => all.get(k)).filter((p): p is Plan => !!p);
  if (!chosen.length) return 0;
  const at = services.now().toISOString();
  return tx(db, () => {
    const ops: ChangeOp[] = [];
    const targets: [string, string][] = [];
    for (const p of chosen) {
      const key = subjectKey("legacy", p.key);
      if (p.apply.table === "fact") {
        if (p.apply.status === "current" && setAside(db, channelId, key)) continue;
        const existing = currentByKey(db, channelId, key);
        if (existing) { targets.push([p.key, existing.id]); continue; }
        const f = insertFact(db, channelId, {
          kind: p.apply.kind, subjectKey: key, text: p.text, basis: "owner", party: (p.apply.party as never) ?? null, status: p.apply.status, statusReason: p.apply.reason,
          private: p.apply.private, refs: [p.apply.ref], dueAt: p.apply.dueAt && !Number.isNaN(Date.parse(p.apply.dueAt)) ? p.apply.dueAt : null, locked: true,
        }, at);
        ops.push(f.op); targets.push([p.key, f.id]);
      } else {
        const existing = db.prepare("SELECT id FROM channel_outcomes WHERE channel_id = ? AND subject_key = ? AND status = 'current'").get(channelId, key) as Row | undefined;
        if (existing) { targets.push([p.key, String(existing.id)]); continue; }
        const max = db.prepare("SELECT MAX(position) AS m FROM channel_outcomes WHERE channel_id = ?").get(channelId) as { m: number | null };
        const id = newId("outcome");
        ops.push(insertRow(db, "channel_outcomes", {
          id, channel_id: channelId, phase_id: null, subject_key: key, label: null, promise: p.text.slice(0, 2000), basis: "owner_account", refs_json: JSON.stringify([p.apply.ref]),
          demonstration: null, demonstration_suggested: 0, dependencies_json: "[]", reviewer: null, review_window: null, position: (max.m ?? -1) + 1, status: "current", locked: 1, created_at: at, updated_at: at,
        }));
        targets.push([p.key, id]);
      }
    }
    const changeId = ops.length ? logChange(db, { channelId, kind: "legacy_import", summary: `Brought forward ${ops.length} earlier record${ops.length === 1 ? "" : "s"}`, at, ops }) : null;
    for (const [key, target] of targets) db.prepare("INSERT INTO channel_legacy_imports (channel_id, legacy_key, target_id, change_id, at) VALUES (?,?,?,?,?) ON CONFLICT(channel_id, legacy_key) DO UPDATE SET target_id = excluded.target_id, change_id = excluded.change_id, at = excluded.at")
      .run(channelId, key, target, changeId, at);
    return ops.length;
  });
}
