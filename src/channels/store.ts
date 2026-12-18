import type { Db } from "../db/index.ts";
import type { ChangeOp, UndoableTable } from "./changes.ts";
import { newId } from "./ids.ts";
import type {
  Basis, Channel, ChannelSource, Entry, EntryMedium, Fact, FactKind, FactStatus, Party, Phase, Reminder, SourceRef, UpdateEffect,
} from "./types.ts";

/** Channel core storage: row mapping, transactions and logged writes. Every write returns a ChangeOp for logChange. */
export class ChannelError extends Error {
  readonly status: 400 | 404 | 409 | 503;
  constructor(status: 400 | 404 | 409 | 503, message: string) { super(message); this.status = status; }
}
export const bad = (message = "Invalid request") => new ChannelError(400, message);
export const notFound = (message = "Not found") => new ChannelError(404, message);
export const conflict = (message: string) => new ChannelError(409, message);

export type Row = Record<string, unknown>;
export type Value = string | number | null;
const str = (v: unknown): string => (v === null || v === undefined ? "" : String(v));
const opt = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));
export function parseJson<T>(v: unknown, fallback: T): T {
  try { return v === null || v === undefined ? fallback : JSON.parse(String(v)) as T; } catch { return fallback; }
}

export const toChannel = (r: Row): Channel => ({
  id: str(r.id), name: str(r.name), client: opt(r.client), kind: r.kind === "internal" ? "internal" : "client", purpose: opt(r.purpose),
  group: opt(r.group_name), position: Number(r.position), pinned: r.pinned === 1, state: r.state as Channel["state"],
  pausedAt: opt(r.paused_at), archivedAt: opt(r.archived_at), createdAt: str(r.created_at), updatedAt: str(r.updated_at), lastViewedAt: opt(r.last_viewed_at),
});
export const toPhase = (r: Row): Phase => ({
  id: str(r.id), channelId: str(r.channel_id), name: str(r.name), stage: r.stage as Phase["stage"], status: r.status as Phase["status"],
  position: Number(r.position), createdAt: str(r.created_at), updatedAt: str(r.updated_at),
});
export const toSource = (r: Row): ChannelSource => ({
  id: str(r.id), channelId: str(r.channel_id), kind: r.kind as ChannelSource["kind"], ref: str(r.ref), label: str(r.label), role: r.role as ChannelSource["role"],
  roleNote: opt(r.role_note), state: r.state as ChannelSource["state"], stateDetail: opt(r.state_detail), checkedAt: opt(r.checked_at), addedAt: str(r.added_at), removedAt: opt(r.removed_at),
});
export const toFact = (r: Row): Fact => ({
  id: str(r.id), channelId: str(r.channel_id), phaseId: opt(r.phase_id), kind: r.kind as FactKind, subjectKey: str(r.subject_key), text: str(r.text),
  basis: r.basis as Basis, party: (opt(r.party) as Party | null), status: r.status as FactStatus, statusReason: opt(r.status_reason), private: r.private === 1,
  refs: parseJson<SourceRef[]>(r.refs_json, []), dueAt: opt(r.due_at), locked: r.locked === 1, entryId: opt(r.entry_id), supersedesId: opt(r.supersedes_id),
  createdAt: str(r.created_at), updatedAt: str(r.updated_at),
});
export const toReminder = (r: Row): Reminder => ({
  id: str(r.id), channelId: str(r.channel_id), kind: r.kind === "quiet" ? "quiet" : "remind", text: str(r.text), factId: opt(r.fact_id), dueAt: opt(r.due_at),
  untilText: opt(r.until_text), unlessText: opt(r.unless_text), state: r.state as Reminder["state"], createdAt: str(r.created_at), acknowledgedAt: opt(r.acknowledged_at),
});
export const toEntry = (r: Row): Entry => ({
  id: str(r.id), channelId: opt(r.channel_id), text: str(r.text), medium: r.medium as EntryMedium, documentId: opt(r.document_id), state: r.state as Entry["state"],
  createdAt: str(r.created_at), effect: parseJson<UpdateEffect | null>(r.effect_json, null),
});

export const ORDER = "ORDER BY pinned DESC, position ASC, created_at ASC, id ASC";
export function getChannel(db: Db, id: string): Channel | null {
  const r = db.prepare("SELECT * FROM channels WHERE id = ?").get(id) as Row | undefined;
  return r ? toChannel(r) : null;
}
export function requireChannel(db: Db, id: string): Channel {
  const c = getChannel(db, id);
  if (!c) throw notFound("Unknown channel");
  return c;
}
/** Active and paused channels in the owner's order (archived only when asked). */
export function listChannels(db: Db, includeArchived = false): Channel[] {
  return (db.prepare(`SELECT * FROM channels ${includeArchived ? "" : "WHERE state != 'archived'"} ${ORDER}`).all() as Row[]).map(toChannel);
}
export const listPhases = (db: Db, channelId: string): Phase[] =>
  (db.prepare("SELECT * FROM channel_phases WHERE channel_id = ? ORDER BY position, created_at, id").all(channelId) as Row[]).map(toPhase);
export const listSources = (db: Db, channelId: string, includeRemoved = true): ChannelSource[] =>
  (db.prepare(`SELECT * FROM channel_sources WHERE channel_id = ? ${includeRemoved ? "" : "AND removed_at IS NULL"} ORDER BY added_at, id`).all(channelId) as Row[]).map(toSource);
export const listFacts = (db: Db, channelId: string, all = false): Fact[] =>
  (db.prepare(`SELECT * FROM channel_facts WHERE channel_id = ? ${all ? "" : "AND status = 'current'"} ORDER BY created_at, id`).all(channelId) as Row[]).map(toFact);
export const listReminders = (db: Db, channelId: string): Reminder[] =>
  (db.prepare("SELECT * FROM channel_reminders WHERE channel_id = ? ORDER BY created_at, id").all(channelId) as Row[]).map(toReminder);
export const listEntries = (db: Db, channelId: string, limit = 30): Entry[] =>
  (db.prepare("SELECT * FROM channel_entries WHERE channel_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?").all(channelId, limit) as Row[]).map(toEntry);
export function getEntry(db: Db, id: string): Entry | null {
  const r = db.prepare("SELECT * FROM channel_entries WHERE id = ?").get(id) as Row | undefined;
  return r ? toEntry(r) : null;
}
export function getFact(db: Db, channelId: string, id: string): Fact | null {
  const r = db.prepare("SELECT * FROM channel_facts WHERE id = ? AND channel_id = ?").get(id, channelId) as Row | undefined;
  return r ? toFact(r) : null;
}

/** Runs `fn` atomically. A savepoint, so it nests inside an outer transaction. */
export function tx<T>(db: Db, fn: () => T): T {
  db.exec("SAVEPOINT channel_tx");
  try { const r = fn(); db.exec("RELEASE channel_tx"); return r; }
  catch (e) { db.exec("ROLLBACK TO channel_tx; RELEASE channel_tx"); throw e; }
}

const COLUMN = /^[a-z_]{1,40}$/;
export function insertRow(db: Db, table: UndoableTable, row: Record<string, Value>): ChangeOp {
  const cols = Object.keys(row);
  if (!cols.every((c) => COLUMN.test(c))) throw new Error("Invalid column");
  db.prepare(`INSERT INTO ${table} (${cols.join(",")}) VALUES (${cols.map(() => "?").join(",")})`).run(...cols.map((c) => row[c] ?? null));
  return { table, id: String(row.id), before: null };
}
/** Updates only the columns that differ; returns the op (with previous values) or null when nothing changed. */
export function updateRow(db: Db, table: UndoableTable, id: string, patch: Record<string, Value>): ChangeOp | null {
  const cols = Object.keys(patch);
  if (!cols.length) return null;
  if (!cols.every((c) => COLUMN.test(c))) throw new Error("Invalid column");
  const current = db.prepare(`SELECT ${cols.join(",")} FROM ${table} WHERE id = ?`).get(id) as Record<string, Value> | undefined;
  if (!current) throw notFound();
  const changed = cols.filter((c) => current[c] !== (patch[c] ?? null));
  if (!changed.length) return null;
  db.prepare(`UPDATE ${table} SET ${changed.map((c) => `${c} = ?`).join(", ")} WHERE id = ?`).run(...changed.map((c) => patch[c] ?? null), id);
  return { table, id, before: Object.fromEntries(changed.map((c) => [c, current[c] ?? null])) };
}

export type FactInput = {
  kind: FactKind; subjectKey: string; text: string; basis: Basis; party?: Party | null; status?: FactStatus; statusReason?: string | null;
  private?: boolean; refs?: SourceRef[]; dueAt?: string | null; locked?: boolean; entryId?: string | null; phaseId?: string | null;
};
export function insertFact(db: Db, channelId: string, f: FactInput, at: string): { id: string; op: ChangeOp } {
  const id = newId("fact");
  const op = insertRow(db, "channel_facts", {
    id, channel_id: channelId, phase_id: f.phaseId ?? null, kind: f.kind, subject_key: f.subjectKey.slice(0, 200), text: f.text.slice(0, 4000), basis: f.basis,
    party: f.party ?? null, status: f.status ?? "current", status_reason: f.statusReason ?? null, private: f.private === false ? 0 : 1,
    refs_json: JSON.stringify(f.refs ?? []), due_at: f.dueAt ?? null, locked: f.locked ? 1 : 0, entry_id: f.entryId ?? null, supersedes_id: null, created_at: at, updated_at: at,
  });
  return { id, op };
}
/** The current fact for a subject key, if any. */
export function currentByKey(db: Db, channelId: string, key: string): Fact | null {
  const r = db.prepare("SELECT * FROM channel_facts WHERE channel_id = ? AND subject_key = ? AND status = 'current'").get(channelId, key) as Row | undefined;
  return r ? toFact(r) : null;
}
/** True when the owner set this subject aside (dismissed, future phase, resolved or retracted): never resurrect it. */
export function setAside(db: Db, channelId: string, key: string): boolean {
  return !!db.prepare("SELECT 1 FROM channel_facts WHERE channel_id = ? AND subject_key = ? AND status IN ('dismissed','future_phase','resolved','retracted') LIMIT 1").get(channelId, key);
}

const DAY = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
export const dayLabel = (iso: string): string => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? iso.slice(0, 10) : DAY.format(d); };
export const ownerRef = (entryId: string, medium: EntryMedium, at: string): SourceRef => ({
  kind: "owner", ref: entryId, locator: null, label: `You, by ${medium === "paste" ? "paste" : medium}, ${dayLabel(at)}`, at, link: null,
});

// ---- body validation helpers (routes and voice share them) ----
export function body(value: unknown, allowed: readonly string[], required: readonly string[] = []): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw bad();
  const o = value as Record<string, unknown>;
  if (Object.keys(o).some((k) => !allowed.includes(k)) || required.some((k) => !Object.hasOwn(o, k))) throw bad();
  return o;
}
export function text(v: unknown, max: number, name: string): string {
  if (typeof v !== "string" || !v.trim() || v.length > max) throw bad(`Invalid ${name}`);
  return v.trim();
}
export function optText(v: unknown, max: number, name: string): string | null {
  if (v === null || v === undefined) return null;
  if (typeof v !== "string" || v.length > max) throw bad(`Invalid ${name}`);
  return v.trim() || null;
}
export function oneOf<T extends string>(v: unknown, allowed: readonly T[], name: string): T {
  const hit = allowed.find((x) => x === v);
  if (!hit) throw bad(`Invalid ${name}`);
  return hit;
}
const ISO_DATE = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})?)?$/;
export function optDate(v: unknown, name: string): string | null {
  if (v === null || v === undefined) return null;
  if (typeof v !== "string" || !ISO_DATE.test(v) || Number.isNaN(Date.parse(v))) throw bad(`Invalid ${name}`);
  return v;
}
