import type { Db } from "../db/index.ts";
import { newId } from "./ids.ts";
import type { ChangeKind, ChannelChange } from "./types.ts";

/**
 * The shared change log and undo for every channel write (core and acceptance/briefs/commercials alike).
 *
 * Record every write as an op inside ONE transaction with the write itself:
 *   - `{ table, id, before: null }`         the row was inserted by this change
 *   - `{ table, id, before: { col: value } }` the row existed; `before` holds the previous values of the columns changed
 * Undo restores `before` columns exactly, and retires inserted rows (never hard-deletes user-visible rows except the
 * two commercial tables, whose rows have no status column). Undo only touches rows still exactly as this change left
 * them (`after` snapshot), so a later edit is never silently overwritten; such rows are reported as skipped.
 */
export const UNDOABLE_TABLES = {
  channel_facts: { retire: { status: "retracted" } },
  channel_outcomes: { retire: { status: "removed" } },
  channel_evidence: { retire: { superseded_at: "$now" } },
  channel_decisions: { retire: { undone_at: "$now" } },
  channel_briefs: { retire: { status: "superseded" } },
  channel_feedback: { retire: { status: "superseded" } },
  channel_reminders: { retire: { state: "cancelled" } },
  channel_sources: { retire: { removed_at: "$now" } },
  channel_phases: { retire: { status: "closed" } },
  channel_terms: { retire: "delete" },
  channel_commercial_events: { retire: "delete" },
  channels: { retire: null },
} as const;
export type UndoableTable = keyof typeof UNDOABLE_TABLES;
type Value = string | number | null;
export type ChangeOp = { table: UndoableTable; id: string; before: Record<string, Value> | null; after?: Record<string, Value> };

function isTable(t: unknown): t is UndoableTable { return typeof t === "string" && Object.hasOwn(UNDOABLE_TABLES, t); }
const COLUMN = /^[a-z_]{1,40}$/;

function snapshot(db: Db, table: UndoableTable, id: string, cols: string[]): Record<string, Value> | null {
  if (!cols.every((c) => COLUMN.test(c))) throw new Error("Invalid column");
  const row = db.prepare(`SELECT ${cols.length ? cols.join(",") : "id"} FROM ${table} WHERE id = ?`).get(id) as Record<string, Value> | undefined;
  return row ?? null;
}

/**
 * Logs one change. Call inside the same transaction as the writes it describes, after they ran, so the `after`
 * snapshot is captured for each op (columns of `before`, or the retire columns for inserted rows).
 */
export function logChange(db: Db, input: { channelId: string; kind: ChangeKind; summary: string; at: string; entryId?: string | null; material?: boolean; ops?: ChangeOp[] }): string {
  const id = newId("change");
  const ops = (input.ops ?? []).map((op) => {
    if (!isTable(op.table)) throw new Error("Not an undoable table");
    const retire = UNDOABLE_TABLES[op.table].retire;
    const cols = op.before ? Object.keys(op.before) : (retire && retire !== "delete" ? Object.keys(retire) : []);
    return { ...op, after: snapshot(db, op.table, op.id, cols) ?? {} };
  });
  db.prepare(`INSERT INTO channel_changes (id, channel_id, at, kind, summary, entry_id, material, undo_json, undone_at) VALUES (?,?,?,?,?,?,?,?,NULL)`)
    .run(id, input.channelId, input.at, input.kind, input.summary.slice(0, 1000), input.entryId ?? null, input.material === false ? 0 : 1, ops.length ? JSON.stringify({ ops }) : null);
  return id;
}

export class UndoError extends Error {
  readonly code: "not_found" | "already_undone" | "not_undoable";
  constructor(code: UndoError["code"], message: string) { super(message); this.code = code; }
}

/** Undoes one change inside a transaction. Returns the undo change id and any rows skipped because they changed since. */
export function undoChange(db: Db, channelId: string, changeId: string, at: string): { undoId: string; skipped: number } {
  const row = db.prepare("SELECT * FROM channel_changes WHERE id = ? AND channel_id = ?").get(changeId, channelId) as
    { summary: string; undo_json: string | null; undone_at: string | null; kind: string } | undefined;
  if (!row) throw new UndoError("not_found", "Unknown change");
  if (row.undone_at) throw new UndoError("already_undone", "Already undone");
  if (!row.undo_json || row.kind === "undo") throw new UndoError("not_undoable", "This change cannot be undone");
  const { ops } = JSON.parse(row.undo_json) as { ops: ChangeOp[] };
  let skipped = 0;
  db.exec("SAVEPOINT channel_undo");
  try {
    for (const op of [...ops].reverse()) {
      if (!isTable(op.table)) continue;
      const after = op.after ?? {};
      const cols = Object.keys(after);
      const current = snapshot(db, op.table, op.id, cols.length ? cols : []);
      if (current === null || cols.some((c) => current[c] !== after[c])) { skipped++; continue; }
      const retire = UNDOABLE_TABLES[op.table].retire;
      if (op.before) {
        const entries = Object.entries(op.before).filter(([c]) => COLUMN.test(c));
        if (entries.length) db.prepare(`UPDATE ${op.table} SET ${entries.map(([c]) => `${c} = ?`).join(", ")} WHERE id = ?`).run(...entries.map(([, v]) => v), op.id);
      } else if (retire === "delete") {
        db.prepare(`DELETE FROM ${op.table} WHERE id = ?`).run(op.id);
      } else if (retire) {
        const entries = Object.entries(retire).map(([c, v]) => [c, v === "$now" ? at : v] as const);
        db.prepare(`UPDATE ${op.table} SET ${entries.map(([c]) => `${c} = ?`).join(", ")} WHERE id = ?`).run(...entries.map(([, v]) => v), op.id);
      }
    }
    db.prepare("UPDATE channel_changes SET undone_at = ? WHERE id = ?").run(at, changeId);
    const undoId = logChange(db, { channelId, kind: "undo", summary: `Undid: ${row.summary}`.slice(0, 1000), at, material: true });
    db.exec("RELEASE channel_undo");
    return { undoId, skipped };
  } catch (error) {
    db.exec("ROLLBACK TO channel_undo; RELEASE channel_undo");
    throw error;
  }
}

export function listChanges(db: Db, channelId: string, limit = 50): ChannelChange[] {
  return (db.prepare("SELECT * FROM channel_changes WHERE channel_id = ? ORDER BY at DESC, rowid DESC LIMIT ?").all(channelId, limit) as Record<string, unknown>[])
    .map((r) => ({
      id: String(r.id), channelId: String(r.channel_id), at: String(r.at), kind: r.kind as ChangeKind, summary: String(r.summary),
      entryId: (r.entry_id as string | null) ?? null, material: r.material === 1, undoable: !!r.undo_json && !r.undone_at && r.kind !== "undo",
      undoneAt: (r.undone_at as string | null) ?? null,
    }));
}
