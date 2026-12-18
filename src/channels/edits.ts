import { logChange, undoChange, UndoError } from "./changes.ts";
import { newId } from "./ids.ts";
import type { ChannelServices } from "./services.ts";
import { bad, conflict, getFact, insertRow, listPhases, listReminders, notFound, requireChannel, tx, updateRow, type Value } from "./store.ts";
import type { FactStatus, Party, PhaseStatus, Reminder, Stage } from "./types.ts";

/** Direct owner edits from the channel page. Each is one logged, undoable change; fact edits lock the fact. */
export function patchFact(services: ChannelServices, channelId: string, factId: string, p: { text?: string; status?: FactStatus; statusReason?: string | null; party?: Party | null; private?: boolean; dueAt?: string | null }): void {
  const { db } = services;
  requireChannel(db, channelId);
  const f = getFact(db, channelId, factId);
  if (!f) throw notFound("Unknown fact");
  if (p.status === "current" && f.status !== "current" && db.prepare("SELECT 1 FROM channel_facts WHERE channel_id = ? AND subject_key = ? AND status = 'current' AND id != ?").get(channelId, f.subjectKey, f.id)) throw conflict("A newer version of this is already current.");
  const patch: Record<string, Value> = { locked: 1 };
  if (p.text !== undefined) patch.text = p.text;
  if (p.status !== undefined) patch.status = p.status;
  if (p.statusReason !== undefined) patch.status_reason = p.statusReason;
  if (p.party !== undefined) patch.party = p.party;
  if (p.private !== undefined) patch.private = p.private ? 1 : 0;
  if (p.dueAt !== undefined) patch.due_at = p.dueAt;
  const at = services.now().toISOString();
  tx(db, () => {
    const op = updateRow(db, "channel_facts", f.id, patch);
    if (!op) return;
    db.prepare("UPDATE channel_facts SET updated_at = ? WHERE id = ?").run(at, f.id);
    const what = p.status && p.status !== f.status ? `${p.status.replace("_", " ")}: ${f.text}${p.statusReason ? ` (${p.statusReason})` : ""}` : `Corrected: ${p.text ?? f.text}`;
    logChange(db, { channelId, kind: "fact", summary: what, at, material: Object.keys(op.before ?? {}).some((c) => c !== "locked" && c !== "private"), ops: [op] });
  });
}

export function addPhase(services: ChannelServices, channelId: string, p: { name: string; stage: Stage; status?: PhaseStatus }): void {
  const { db } = services;
  requireChannel(db, channelId);
  const at = services.now().toISOString();
  const position = listPhases(db, channelId).reduce((m, x) => Math.max(m, x.position + 1), 0);
  tx(db, () => {
    const op = insertRow(db, "channel_phases", { id: newId("phase"), channel_id: channelId, name: p.name, stage: p.stage, status: p.status ?? "active", position, created_at: at, updated_at: at });
    logChange(db, { channelId, kind: "phase", summary: `Added ${p.name}`, at, ops: [op] });
  });
}

export function patchPhase(services: ChannelServices, channelId: string, phaseId: string, p: { name?: string; stage?: Stage; status?: PhaseStatus; position?: number }): void {
  const { db } = services;
  const phase = listPhases(db, channelId).find((x) => x.id === phaseId);
  if (!phase) throw notFound("Unknown phase");
  const at = services.now().toISOString();
  tx(db, () => {
    const op = updateRow(db, "channel_phases", phaseId, { ...(p.name ? { name: p.name } : {}), ...(p.stage ? { stage: p.stage } : {}), ...(p.status ? { status: p.status } : {}), ...(p.position !== undefined ? { position: p.position } : {}) });
    if (!op) return;
    db.prepare("UPDATE channel_phases SET updated_at = ? WHERE id = ?").run(at, phaseId);
    logChange(db, { channelId, kind: "phase", summary: `${p.status && p.status !== phase.status ? `${phase.name}: ${p.status.replace("_", " ")}` : `Updated ${p.name ?? phase.name}`}`, at, material: p.position === undefined || !!p.status || !!p.stage, ops: [op] });
  });
}

export function addReminder(services: ChannelServices, channelId: string, r: { kind: Reminder["kind"]; text: string; factId: string | null; dueAt: string | null; untilText: string | null; unlessText: string | null }): void {
  const { db } = services;
  requireChannel(db, channelId);
  if (r.factId && !getFact(db, channelId, r.factId)) throw notFound("Unknown fact");
  const at = services.now().toISOString();
  tx(db, () => {
    const op = insertRow(db, "channel_reminders", { id: newId("reminder"), channel_id: channelId, kind: r.kind, text: r.text, fact_id: r.factId, due_at: r.dueAt, until_text: r.untilText, unless_text: r.unlessText, state: "active", created_at: at, acknowledged_at: null });
    logChange(db, { channelId, kind: "reminder", summary: r.kind === "quiet" ? `Quiet: ${r.text}` : `Reminder: ${r.text}`, at, ops: [op] });
  });
}

export function patchReminder(services: ChannelServices, channelId: string, reminderId: string, state: Reminder["state"]): void {
  const { db } = services;
  const r = listReminders(db, channelId).find((x) => x.id === reminderId);
  if (!r) throw notFound("Unknown reminder");
  const at = services.now().toISOString();
  tx(db, () => {
    const op = updateRow(db, "channel_reminders", r.id, { state, acknowledged_at: state === "acknowledged" ? at : r.acknowledgedAt });
    if (op) logChange(db, { channelId, kind: "reminder", summary: `${state === "acknowledged" ? "Acknowledged" : state === "done" ? "Done" : state === "cancelled" ? "Cancelled" : "Reactivated"}: ${r.text}`, at, material: false, ops: [op] });
  });
}

export function undo(services: ChannelServices, channelId: string, changeId: string): { skipped: number } {
  requireChannel(services.db, channelId);
  try {
    const at = services.now().toISOString();
    return tx(services.db, () => {
      const r = undoChange(services.db, channelId, changeId, at);
      // An entry whose every change is undone reads as undone.
      services.db.prepare(`UPDATE channel_entries SET state = 'undone' WHERE channel_id = ? AND state IN ('applied','saved') AND id = (SELECT entry_id FROM channel_changes WHERE id = ?)
        AND NOT EXISTS (SELECT 1 FROM channel_changes c WHERE c.entry_id = channel_entries.id AND c.kind != 'undo' AND c.undone_at IS NULL)`).run(channelId, changeId);
      return { skipped: r.skipped };
    });
  } catch (e) {
    if (e instanceof UndoError) throw e.code === "not_found" ? notFound("Unknown change") : e.code === "already_undone" ? conflict("Already undone") : bad("This change cannot be undone");
    throw e;
  }
}
