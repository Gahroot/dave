import type { Db } from "../db/index.ts";
import { isId, type Brief, type CommercialEvent, type Decision, type Evidence, type FeedbackItem, type Outcome, type Party, type Phase, type RefKind, type SourceRef, type Term } from "./types.ts";

/**
 * Shared plumbing for the acceptance, briefs and commercials work: row mapping, validation, nested transactions and
 * the error type the work routes turn into `{error}` replies.
 */
export class WorkError extends Error {
  readonly status: 400 | 404 | 409 | 503;
  constructor(status: WorkError["status"], message: string) { super(message); this.status = status; }
}

let savepoints = 0;
/** Runs `fn` inside a savepoint, so it nests inside any caller's transaction and rolls back on error. */
export function tx<T>(db: Db, fn: () => T): T {
  const name = `channel_work_${++savepoints}`;
  db.exec(`SAVEPOINT ${name}`);
  try {
    const result = fn();
    db.exec(`RELEASE ${name}`);
    return result;
  } catch (error) {
    db.exec(`ROLLBACK TO ${name}; RELEASE ${name}`);
    throw error;
  }
}

export type Row = Record<string, unknown>;
const str = (v: unknown): string | null => (typeof v === "string" ? v : null);
const parseJson = <T>(v: unknown, fallback: T): T => { try { return typeof v === "string" ? JSON.parse(v) as T : fallback; } catch { return fallback; } };

export function requireChannel(db: Db, channelId: string): { id: string; name: string; client: string | null; kind: string } {
  if (!isId("channel", channelId)) throw new WorkError(404, "Unknown channel");
  const row = db.prepare("SELECT id, name, client, kind FROM channels WHERE id = ?").get(channelId) as Row | undefined;
  if (!row) throw new WorkError(404, "Unknown channel");
  return { id: String(row.id), name: String(row.name), client: str(row.client), kind: String(row.kind) };
}

export function phasesOf(db: Db, channelId: string): Phase[] {
  return (db.prepare("SELECT * FROM channel_phases WHERE channel_id = ? ORDER BY position, created_at, id").all(channelId) as Row[]).map((r) => ({
    id: String(r.id), channelId: String(r.channel_id), name: String(r.name), stage: r.stage as Phase["stage"], status: r.status as Phase["status"],
    position: Number(r.position), createdAt: String(r.created_at), updatedAt: String(r.updated_at),
  }));
}

/** Validates an optional phase id against the channel. undefined stays undefined (not given). */
export function checkPhase(db: Db, channelId: string, phaseId: unknown): string | null | undefined {
  if (phaseId === undefined) return undefined;
  if (phaseId === null || phaseId === "") return null;
  if (!isId("phase", phaseId)) throw new WorkError(400, "Invalid phase");
  const row = db.prepare("SELECT id FROM channel_phases WHERE id = ? AND channel_id = ?").get(phaseId, channelId);
  if (!row) throw new WorkError(404, "Unknown phase");
  return phaseId;
}

export function outcomeFromRow(r: Row): Omit<Outcome, "verification" | "verificationWhy" | "decision"> {
  return {
    id: String(r.id), channelId: String(r.channel_id), phaseId: str(r.phase_id), label: str(r.label), promise: String(r.promise),
    basis: r.basis as Outcome["basis"], refs: parseJson<SourceRef[]>(r.refs_json, []), demonstration: str(r.demonstration),
    demonstrationSuggested: r.demonstration_suggested === 1, dependencies: parseJson<{ text: string; party: Party }[]>(r.dependencies_json, []),
    reviewer: str(r.reviewer), reviewWindow: str(r.review_window), position: Number(r.position), status: r.status as Outcome["status"],
    locked: r.locked === 1, createdAt: String(r.created_at), updatedAt: String(r.updated_at),
  };
}
export function evidenceFromRow(r: Row): Evidence {
  return {
    id: String(r.id), channelId: String(r.channel_id), outcomeId: str(r.outcome_id), kind: r.kind as Evidence["kind"], summary: String(r.summary),
    result: r.result as Evidence["result"], observedAt: String(r.observed_at), version: str(r.version), environment: str(r.environment),
    appliesToAgreed: r.applies_to_agreed === null || r.applies_to_agreed === undefined ? null : r.applies_to_agreed === 1,
    mismatchWhy: str(r.mismatch_why), refs: parseJson<SourceRef[]>(r.refs_json, []), createdAt: String(r.created_at), supersededAt: str(r.superseded_at),
  };
}
export function decisionFromRow(r: Row): Decision {
  return {
    id: String(r.id), channelId: String(r.channel_id), outcomeId: str(r.outcome_id), phaseId: str(r.phase_id), kind: r.kind as Decision["kind"],
    by: str(r.by_whom), at: String(r.at), conditions: str(r.conditions), basis: r.basis as Decision["basis"], refs: parseJson<SourceRef[]>(r.refs_json, []),
    createdAt: String(r.created_at), undoneAt: str(r.undone_at),
  };
}
export function feedbackFromRow(r: Row): FeedbackItem {
  return {
    id: String(r.id), channelId: String(r.channel_id), text: String(r.text), refs: parseJson<SourceRef[]>(r.refs_json, []),
    classification: r.classification as FeedbackItem["classification"], groupKey: String(r.group_key), outcomeId: str(r.outcome_id),
    briefLineageId: str(r.brief_lineage_id), status: r.status as FeedbackItem["status"], createdAt: String(r.created_at),
  };
}
export function briefFromRow(r: Row): Brief {
  return {
    id: String(r.id), lineageId: String(r.lineage_id), version: Number(r.version), channelId: String(r.channel_id), phaseId: str(r.phase_id),
    title: String(r.title), goal: String(r.goal), prd: String(r.prd), status: r.status as Brief["status"], changeNote: str(r.change_note),
    outcomeIds: parseJson<string[]>(r.outcome_ids_json, []), feedbackIds: parseJson<string[]>(r.feedback_ids_json, []), ownerEdited: r.owner_edited === 1,
    createdAt: String(r.created_at), updatedAt: String(r.updated_at),
  };
}
export function termFromRow(r: Row): Term {
  return {
    id: String(r.id), channelId: String(r.channel_id), phaseId: str(r.phase_id), kind: r.kind as Term["kind"], text: String(r.text),
    amountCents: r.amount_cents === null ? null : Number(r.amount_cents), currency: str(r.currency), trigger: (r.trigger_event as Term["trigger"]) ?? null,
    offsetDays: r.offset_days === null ? null : Number(r.offset_days), dayBasis: (r.day_basis as Term["dayBasis"]) ?? null, fixedDate: str(r.fixed_date),
    basis: r.basis as Term["basis"], refs: parseJson<SourceRef[]>(r.refs_json, []), createdAt: String(r.created_at), updatedAt: String(r.updated_at),
  };
}
export function eventFromRow(r: Row): CommercialEvent {
  return {
    id: String(r.id), channelId: String(r.channel_id), phaseId: str(r.phase_id), termId: str(r.term_id), kind: r.kind as CommercialEvent["kind"],
    amountCents: r.amount_cents === null ? null : Number(r.amount_cents), currency: str(r.currency), at: str(r.at), basis: r.basis as CommercialEvent["basis"],
    refs: parseJson<SourceRef[]>(r.refs_json, []), note: str(r.note), createdAt: String(r.created_at),
  };
}

// ---------- Input validation ----------
export function isObject(v: unknown): v is Record<string, unknown> { return typeof v === "object" && v !== null && !Array.isArray(v); }
export function body(v: unknown): Record<string, unknown> { return isObject(v) ? v : {}; }

export function text(v: unknown, name: string, max: number, required: true): string;
export function text(v: unknown, name: string, max: number, required?: false): string | null | undefined;
export function text(v: unknown, name: string, max: number, required = false): string | null | undefined {
  if (v === undefined) { if (required) throw new WorkError(400, `${name} is required`); return undefined; }
  if (v === null) { if (required) throw new WorkError(400, `${name} is required`); return null; }
  if (typeof v !== "string") throw new WorkError(400, `${name} must be text`);
  const t = v.trim();
  if (!t) { if (required) throw new WorkError(400, `${name} is required`); return null; }
  if (t.length > max) throw new WorkError(400, `${name} is too long`);
  return t;
}
export function oneOf<T extends string>(v: unknown, values: readonly T[], name: string, required: true): T;
export function oneOf<T extends string>(v: unknown, values: readonly T[], name: string, required?: false): T | null | undefined;
export function oneOf<T extends string>(v: unknown, values: readonly T[], name: string, required = false): T | null | undefined {
  if (v === undefined || v === null) { if (required) throw new WorkError(400, `${name} is required`); return v as null | undefined; }
  if (typeof v !== "string" || !(values as readonly string[]).includes(v)) throw new WorkError(400, `Invalid ${name}`);
  return v as T;
}
export function isoDate(v: unknown, name: string): string | null | undefined {
  if (v === undefined || v === null) return v as null | undefined;
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}(T[\d:.]+(Z|[+-]\d{2}:\d{2})?)?$/.test(v) || Number.isNaN(Date.parse(v))) throw new WorkError(400, `Invalid ${name}`);
  return v;
}
export function intOrNull(v: unknown, name: string, min = 0, max = 1e13): number | null | undefined {
  if (v === undefined || v === null) return v as null | undefined;
  if (typeof v !== "number" || !Number.isInteger(v) || v < min || v > max) throw new WorkError(400, `${name} must be a whole number`);
  return v;
}
export function boolOrNull(v: unknown, name: string): boolean | null | undefined {
  if (v === undefined || v === null || typeof v === "boolean") return v as boolean | null | undefined;
  throw new WorkError(400, `Invalid ${name}`);
}
export const PARTIES: readonly Party[] = ["me", "client", "third_party", "unknown"];
const REF_KINDS: readonly RefKind[] = ["owner", "document", "meeting", "project", "work", "legacy", "inference"];
export function refsInput(v: unknown): SourceRef[] | undefined {
  if (v === undefined) return undefined;
  if (!Array.isArray(v) || v.length > 50) throw new WorkError(400, "Invalid refs");
  return v.map((r) => {
    if (!isObject(r)) throw new WorkError(400, "Invalid refs");
    return {
      kind: oneOf(r.kind, REF_KINDS, "ref kind", true), ref: text(r.ref, "ref", 400) ?? null, locator: text(r.locator, "locator", 200) ?? null,
      label: text(r.label, "ref label", 300) ?? "Source", at: isoDate(r.at, "ref date") ?? null, link: text(r.link, "link", 400) ?? null,
    };
  });
}
export function dependenciesInput(v: unknown): { text: string; party: Party }[] | undefined {
  if (v === undefined) return undefined;
  if (v === null) return [];
  if (!Array.isArray(v) || v.length > 30) throw new WorkError(400, "Invalid dependencies");
  return v.map((d) => {
    if (!isObject(d)) throw new WorkError(400, "Invalid dependencies");
    return { text: text(d.text, "dependency", 500, true), party: oneOf(d.party, PARTIES, "party") ?? "unknown" };
  });
}

// ---------- Plain words ----------
const NUMBER_WORDS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen", "twenty"];
export function numberWord(n: number, capital = false): string {
  const w = n >= 0 && n < NUMBER_WORDS.length ? NUMBER_WORDS[n]! : String(n);
  return capital ? w.charAt(0).toUpperCase() + w.slice(1) : w;
}
export function plural(n: number, one: string, many = `${one}s`): string { return `${numberWord(n)} ${n === 1 ? one : many}`; }
export function listWords(items: string[]): string {
  if (items.length <= 1) return items[0] ?? "";
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}
export function outcomeName(o: { label: string | null; promise: string }): string {
  return o.label ?? (o.promise.length > 60 ? `${o.promise.slice(0, 57)}…` : o.promise);
}

/** Reads a selected document's text (paged), capped. null when unknown or not ready. */
export function readDocumentText(read: (id: string, opts: { offset?: number }) => { text: string; nextOffset: number | null } | null, id: string, cap = 60_000): string | null {
  let offset = 0; let out = ""; let first = true;
  for (let i = 0; i < 50; i++) {
    const page = read(id, { offset });
    if (!page) return first ? null : out;
    first = false;
    out += page.text;
    if (page.nextOffset === null || out.length >= cap || page.nextOffset <= offset) break;
    offset = page.nextOffset;
  }
  return out.slice(0, cap);
}
