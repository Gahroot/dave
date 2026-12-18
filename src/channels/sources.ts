import type { PortfolioProject } from "../shared/types.ts";
import type { MeetingRow } from "../meetings/types.ts";
import { logChange, type ChangeOp } from "./changes.ts";
import { newId, subjectKey } from "./ids.ts";
import type { ChannelServices } from "./services.ts";
import {
  bad, conflict, insertRow, listFacts, listSources, notFound, oneOf, optText, requireChannel, text, toSource, tx, updateRow, type Row,
} from "./store.ts";
import {
  SOURCE_ROLES, type AddSourceInput, type Catalog, type ChannelSource, type CoverageState, type CoverageSummary, type Fact, type Line, type SourceKind, type SourceRef,
} from "./types.ts";

/** Sources a channel follows: the catalog to choose from, coverage (selected vs understood), add/remove/move/impact. */
export const SOURCE_KINDS: readonly SourceKind[] = ["project", "document", "meeting", "meeting_series", "note"];
const MONTHS = /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\b/g;

/** Every discovered project (active, other, hidden), each once. Discovery never enrolls anything. */
export function catalogProjects(services: ChannelServices): Map<string, PortfolioProject> {
  const pf = services.catalog();
  const out = new Map<string, PortfolioProject>();
  if (pf) for (const p of [...pf.active, ...pf.other, ...pf.hidden]) if (!out.has(p.id)) out.set(p.id, p);
  return out;
}
function safeMeetings(services: ChannelServices): MeetingRow[] { try { return services.meetings.list(); } catch { return []; } }
/** A recurring meeting's key: its title without dates, numbers and punctuation. */
export const seriesKey = (title: string): string => `series:${subjectKey(title.toLowerCase().replace(MONTHS, " ").replace(/[0-9]+(st|nd|rd|th)?/g, " "))}`;
export const seriesMeetings = (services: ChannelServices, key: string): MeetingRow[] => safeMeetings(services).filter((m) => seriesKey(m.title) === key);
const meetingAt = (m: MeetingRow): string => m.startedAt ?? m.createdAt;

function usage(services: ChannelServices): Map<string, string[]> {
  const rows = services.db.prepare("SELECT s.kind, s.ref, s.channel_id FROM channel_sources s JOIN channels c ON c.id = s.channel_id WHERE s.removed_at IS NULL ORDER BY c.position").all() as Row[];
  const m = new Map<string, string[]>();
  for (const r of rows) { const k = `${String(r.kind)}\u0000${String(r.ref)}`; m.set(k, [...(m.get(k) ?? []), String(r.channel_id)]); }
  return m;
}

export function catalog(services: ChannelServices, q: string): Catalog {
  const used = usage(services);
  const ids = (kind: SourceKind, ref: string) => used.get(`${kind}\u0000${ref}`) ?? [];
  const needle = q.trim().toLowerCase();
  const hit = (...xs: (string | null | undefined)[]) => !needle || xs.some((x) => !!x && x.toLowerCase().includes(needle));
  const projects = [...catalogProjects(services).values()].filter((p) => hit(p.name, p.canonicalPath)).map((p) => {
    const a = p.activity;
    const last = [a.lastCommitAt, a.lastAgentSessionAt, a.lastTaskUpdateAt].filter((x): x is string => !!x).sort().pop() ?? null;
    return { id: p.id, name: p.name, path: p.canonicalPath, exists: p.exists, lastActivityAt: last, channelIds: ids("project", p.id) };
  }).sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  const all = safeMeetings(services).filter((m) => m.status !== "forgotten");
  const meetings = all.filter((m) => hit(m.title)).slice(0, 300).map((m) => ({ recordingId: m.recordingId, title: m.title, at: meetingAt(m), channelIds: ids("meeting", m.recordingId) }));
  let docs: Catalog["documents"] = [];
  try {
    docs = services.documents.list({ limit: 300 }).filter((d) => hit(d.name))
      .map((d) => ({ id: d.id, name: d.name, kind: d.kind, textState: d.textState, createdAt: d.createdAt, channelIds: ids("document", d.id) }));
  } catch { docs = []; }
  const groups = new Map<string, MeetingRow[]>();
  for (const m of all) { const k = seriesKey(m.title); groups.set(k, [...(groups.get(k) ?? []), m]); }
  const series = [...groups].filter(([, ms]) => ms.length > 1 && ms.some((m) => hit(m.title)))
    .map(([key, ms]) => ({ key, label: ms[0]?.title ?? key, count: ms.length })).sort((a, b) => a.label.localeCompare(b.label));
  return { projects, meetings, documents: docs, series };
}

/** What DAVE can actually read of one source right now. Deterministic; no model. */
export function checkSource(services: ChannelServices, s: Pick<ChannelSource, "kind" | "ref">): { state: CoverageState; detail: string | null } {
  if (s.ref.startsWith("missing:")) return { state: "missing", detail: "Referenced but not provided." };
  switch (s.kind) {
    case "note": return { state: "readable", detail: null };
    case "project": {
      const p = catalogProjects(services).get(s.ref);
      if (!p) return { state: "unavailable", detail: "DAVE can't find this project in its latest scan." };
      if (!p.exists) return { state: "unavailable", detail: "The project folder no longer exists." };
      return p.scanStatus === "unavailable" ? { state: "partial", detail: "The last scan could not read this project." } : { state: "readable", detail: null };
    }
    case "document": {
      const d = services.documents.get(s.ref);
      if (!d) return { state: "unavailable", detail: "The document was deleted." };
      if (d.textState === "pending") return { state: "reviewing", detail: "Still reading the text." };
      if (d.textState !== "ready") return { state: "unavailable", detail: "DAVE could not read any text in it." };
      return d.textChars > 0 ? { state: "readable", detail: null } : { state: "partial", detail: "No text was found in it." };
    }
    case "meeting": {
      const m = safeMeetings(services).find((x) => x.recordingId === s.ref);
      if (!m) return { state: "unavailable", detail: "The meeting is not in DAVE any more." };
      if (m.status === "analyzed") return { state: "readable", detail: null };
      if (m.status === "imported" || m.status === "waiting") return { state: "partial", detail: "Not analysed yet, so only its title is used." };
      return { state: "unavailable", detail: `The meeting could not be used (${m.status}).` };
    }
    case "meeting_series": {
      const ms = seriesMeetings(services, s.ref);
      if (!ms.length) return { state: "partial", detail: "No meetings in this series yet." };
      return ms.some((m) => m.status === "analyzed") ? { state: "readable", detail: null } : { state: "partial", detail: "None of its meetings is analysed yet." };
    }
  }
}

const REF_KIND: Record<SourceKind, SourceRef["kind"][]> = { project: ["project", "work"], document: ["document"], meeting: ["meeting"], meeting_series: ["meeting"], note: ["owner"] };
/** Whether a claim's ref points at this source. */
export function refOf(services: ChannelServices, s: ChannelSource): (r: SourceRef) => boolean {
  const series = s.kind === "meeting_series" ? new Set(seriesMeetings(services, s.ref).map((m) => m.recordingId)) : null;
  return (r) => REF_KIND[s.kind].includes(r.kind) && (r.kind === "work" ? r.locator === s.ref || r.ref === s.ref : series ? !!r.ref && series.has(r.ref) : r.ref === s.ref);
}
const evidenceRefs = (f: { refs: SourceRef[] }) => f.refs.filter((r) => r.kind !== "owner" && r.kind !== "inference");

/** Claims that depend on a source, and whether anything else supports them. */
export function impact(services: ChannelServices, channelId: string, sourceId: string): Line[] {
  const s = listSources(services.db, channelId).find((x) => x.id === sourceId);
  if (!s) throw notFound("Unknown source");
  const match = refOf(services, s);
  const facts = listFacts(services.db, channelId).filter((f) => f.refs.some(match)).map((f) => ({ text: f.text, refs: [f.id], only: evidenceRefs(f).every(match) && !f.refs.some((r) => r.kind === "owner") }));
  const outcomes = (services.db.prepare("SELECT id, promise, refs_json FROM channel_outcomes WHERE channel_id = ? AND status = 'current'").all(channelId) as Row[])
    .map((r) => ({ id: String(r.id), text: String(r.promise), refs: JSON.parse(String(r.refs_json)) as SourceRef[] })).filter((o) => o.refs.some(match))
    .map((o) => ({ text: `Outcome: ${o.text}`, refs: [o.id], only: o.refs.every(match) }));
  return [...facts, ...outcomes].map((x) => ({ text: x.text, refs: x.refs, why: x.only ? "Relies only on this source; it would no longer count." : "Also supported elsewhere; only this support goes." }));
}

/** Facts whose independent evidence comes only from removed sources (removed sources never count as evidence again). */
export function removedOnly(services: ChannelServices, sources: ChannelSource[]): (f: Fact) => boolean {
  const removed = sources.filter((s) => s.removedAt).map((s) => refOf(services, s));
  if (!removed.length) return () => false;
  return (f) => {
    if (f.basis === "owner" || f.basis === "open_question" || f.refs.some((r) => r.kind === "owner")) return false;
    const ev = evidenceRefs(f);
    return ev.length > 0 && ev.every((r) => removed.some((m) => m(r)));
  };
}

export function coverageSummary(services: ChannelServices, sources: ChannelSource[], facts: Fact[]): CoverageSummary {
  const active = sources.filter((s) => !s.removedAt);
  const count = (st: CoverageState) => active.filter((s) => s.state === st).length;
  const notes: string[] = [];
  const affected: CoverageSummary["affected"] = [];
  for (const s of active) {
    if (s.state === "missing") notes.push(`${s.label} is referenced but was not provided.`);
    else if (s.state === "unavailable" || s.state === "partial") notes.push(`${s.label}: ${s.stateDetail ?? (s.state === "partial" ? "only partly readable" : "could not be read")}`);
    else if (s.state === "selected") notes.push(`${s.label} is selected but not reviewed yet.`);
    if (s.state !== "unavailable" && s.state !== "partial" && s.state !== "missing") continue;
    const match = refOf(services, s);
    const relying = facts.filter((f) => f.refs.some(match));
    if (relying.length) for (const f of relying.slice(0, 5)) affected.push({ sourceId: s.id, conclusion: f.text });
    else affected.push({ sourceId: s.id, conclusion: `Anything in ${s.label} is not part of DAVE's understanding yet.` });
  }
  return { selected: active.length, readable: count("readable"), reviewing: count("reviewing") + count("selected"), partial: count("partial"), unavailable: count("unavailable"), missing: count("missing"), notes, affected };
}

function labelFor(services: ChannelServices, kind: SourceKind, ref: string): string | null {
  if (ref.startsWith("missing:")) return ref.slice(8).replace(/[-_]+/g, " ").trim() || "Missing source";
  if (kind === "project") return catalogProjects(services).get(ref)?.name ?? null;
  if (kind === "document") return services.documents.get(ref)?.name ?? null;
  if (kind === "meeting") { const m = safeMeetings(services).find((x) => x.recordingId === ref); return m ? `${m.title}, ${meetingAt(m).slice(0, 10)}` : null; }
  if (kind === "meeting_series") return seriesMeetings(services, ref)[0]?.title ?? null;
  return "Note";
}

export function parseSourceItems(v: unknown): AddSourceInput[] {
  if (!Array.isArray(v) || v.length < 1 || v.length > 50) throw bad("Send 1 to 50 sources");
  return v.map((item) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) throw bad();
    const o = item as Record<string, unknown>;
    if (Object.keys(o).some((k) => !["kind", "ref", "role", "roleNote", "label"].includes(k))) throw bad();
    const kind = oneOf(o.kind, SOURCE_KINDS, "kind");
    const ref = text(o.ref, 400, "ref");
    if (kind === "meeting" && !/^\d{1,20}$/.test(ref) && !ref.startsWith("missing:")) throw bad("Invalid meeting");
    return { kind, ref, ...(o.role !== undefined ? { role: oneOf(o.role, SOURCE_ROLES, "role") } : {}), roleNote: optText(o.roleNote, 1000, "roleNote"), label: optText(o.label, 300, "label") };
  });
}

/** Adds several sources at once. A removed source comes back only through this explicit add. */
export function addSources(services: ChannelServices, channelId: string, items: AddSourceInput[]): void {
  const { db } = services;
  requireChannel(db, channelId);
  const at = services.now().toISOString();
  const hasCatalog = services.catalog() !== null;
  const resolved = items.map((i) => {
    const label = labelFor(services, i.kind, i.ref);
    if (!i.ref.startsWith("missing:")) {
      if (i.kind === "document" && !label) throw notFound("Unknown document");
      if (i.kind === "meeting" && !label) throw notFound("Unknown meeting");
      if (i.kind === "project" && !label && hasCatalog) throw notFound("Unknown project");
    }
    return { ...i, explicit: !!i.label, label: (i.label ?? label ?? i.ref).slice(0, 300) };
  });
  tx(db, () => {
    const ops: ChangeOp[] = [];
    const names: string[] = [];
    for (const i of resolved) {
      const existing = db.prepare("SELECT * FROM channel_sources WHERE channel_id = ? AND kind = ? AND ref = ?").get(channelId, i.kind, i.ref) as Row | undefined;
      const missing = i.ref.startsWith("missing:");
      // What DAVE can read is checked at once; review then turns readable material into facts.
      const check = checkSource(services, i);
      if (existing) {
        const s = toSource(existing);
        const op = updateRow(db, "channel_sources", s.id, {
          removed_at: null, role: i.role ?? s.role, role_note: i.roleNote !== undefined && i.roleNote !== null ? i.roleNote : s.roleNote,
          ...(i.explicit ? { label: i.label } : {}),
          ...(s.removedAt ? { state: check.state, state_detail: check.detail, checked_at: at } : {}),
        });
        if (op) { ops.push(op); names.push(i.label); }
      } else {
        ops.push(insertRow(db, "channel_sources", {
          id: newId("source"), channel_id: channelId, kind: i.kind, ref: i.ref, label: i.label, role: i.role ?? "primary", role_note: i.roleNote ?? null,
          state: check.state, state_detail: check.detail, checked_at: missing ? null : at, content_hash: null, added_at: at, removed_at: null,
        }));
        names.push(i.label);
      }
    }
    if (ops.length) logChange(db, { channelId, kind: "source", summary: `Added ${names.length === 1 ? names[0] : `${names.length} sources: ${names.slice(0, 4).join(", ")}`}`, at, ops });
  });
}

function sourceOf(services: ChannelServices, channelId: string, sourceId: string): ChannelSource {
  const s = listSources(services.db, channelId).find((x) => x.id === sourceId);
  if (!s) throw notFound("Unknown source");
  return s;
}

/** Role, note, label; `retry` re-checks what DAVE can read now without starting over. */
export function patchSource(services: ChannelServices, channelId: string, sourceId: string, p: { role?: ChannelSource["role"]; roleNote?: string | null; label?: string; retry?: boolean }): void {
  const s = sourceOf(services, channelId, sourceId);
  if (s.removedAt) throw conflict("That source was removed. Add it again to use it.");
  const at = services.now().toISOString();
  const check = p.retry ? checkSource(services, s) : null;
  tx(services.db, () => {
    const op = updateRow(services.db, "channel_sources", s.id, {
      ...(p.role ? { role: p.role } : {}), ...(p.roleNote !== undefined ? { role_note: p.roleNote } : {}), ...(p.label ? { label: p.label } : {}),
      ...(check ? { state: check.state, state_detail: check.detail, checked_at: at } : {}),
    });
    if (op) logChange(services.db, { channelId, kind: "source", summary: p.retry ? `Re-checked ${s.label}` : `Changed how ${s.label} is used`, at, material: !!p.role, ops: [op] });
  });
}

export function removeSource(services: ChannelServices, channelId: string, sourceId: string): void {
  const s = sourceOf(services, channelId, sourceId);
  if (s.removedAt) return;
  const at = services.now().toISOString();
  tx(services.db, () => {
    const op = updateRow(services.db, "channel_sources", s.id, { removed_at: at });
    if (op) logChange(services.db, { channelId, kind: "source", summary: `Removed ${s.label}`, at, ops: [op] });
  });
}

/** Moves the association only. Facts, notes and conclusions stay where they were and are never copied. */
export function moveSource(services: ChannelServices, channelId: string, sourceId: string, targetId: string): void {
  const { db } = services;
  const s = sourceOf(services, channelId, sourceId);
  const target = requireChannel(db, targetId);
  if (targetId === channelId) throw bad("Pick another channel");
  if (s.removedAt) throw conflict("That source was removed.");
  const there = db.prepare("SELECT * FROM channel_sources WHERE channel_id = ? AND kind = ? AND ref = ?").get(targetId, s.kind, s.ref) as Row | undefined;
  if (there && !toSource(there).removedAt) throw conflict(`${target.name} already uses ${s.label}.`);
  const at = services.now().toISOString();
  const check = checkSource(services, s);
  tx(db, () => {
    const op = there
      ? updateRow(db, "channel_sources", String(there.id), { removed_at: null, role: s.role, role_note: s.roleNote, state: check.state, state_detail: check.detail })
      : insertRow(db, "channel_sources", { id: newId("source"), channel_id: targetId, kind: s.kind, ref: s.ref, label: s.label, role: s.role, role_note: s.roleNote, state: check.state, state_detail: check.detail, checked_at: at, content_hash: null, added_at: at, removed_at: null });
    if (op) logChange(db, { channelId: targetId, kind: "source", summary: `Moved ${s.label} here`, at, ops: [op] });
    const gone = updateRow(db, "channel_sources", s.id, { removed_at: at });
    if (gone) logChange(db, { channelId, kind: "source", summary: `Moved ${s.label} to ${target.name}`, at, ops: [gone] });
  });
}
