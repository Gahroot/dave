import type { Db } from '../db/index.ts';
import { formatSeconds } from '../meetings/transcript.ts';
import type { AskCoverage, AskFacets, AskFilter, AskMeetingRef, AskMode, AskPerson, AskSource } from './types.ts';
import { firstChunks, ftsQuery, meetingsMatching, searchChunks, searchTerms, type ChunkHit } from './index.ts';

type Row = Record<string, unknown>;

/** What retrieval knows about a meeting. Never carries the transcript. */
export type MeetingMeta = {
  recordingId: string;
  title: string;
  at: string;
  url: string | null;
  recordedBy: string;
  attendees: { name: string | null; email: string | null; domain: string | null; external: boolean; speakerName: string | null }[];
  companies: string[];
  fathomSummary: string | null;
  daveSummary: string | null;
  status: string;
  projectId: string | null;
  projectName: string | null;
  searchable: boolean;
  /** Speaker labels heard in the transcript (Fathom's display names), in first-heard order. */
  speakers: string[];
};

const parse = <T>(v: unknown, fallback: T): T => { if (typeof v !== 'string') return fallback; try { return JSON.parse(v) as T; } catch { return fallback; } };
const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const norm = (s: string): string => s.toLowerCase().normalize('NFKC').replace(/[^\p{L}\p{N}]+/gu, '');

/** Speaker labels per meeting, from the search index (no transcript parsing). */
function speakersByMeeting(db: Db): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const r of db.prepare('SELECT recording_id, speakers FROM ask_chunks').all() as Row[]) {
    const id = String(r.recording_id);
    const list = out.get(id) ?? [];
    for (const s of String(r.speakers ?? '').split(', ')) { const t = s.trim(); if (t && !list.includes(t)) list.push(t); }
    out.set(id, list);
  }
  return out;
}

/** Phones, rooms and placeholders Fathom names as speakers: never people. */
const NOT_A_PERSON = /\b(iphone|ipad|android|phone|galaxy|pixel|macbook|conference room|meeting room|zoom room|unknown speaker|speaker \d+)\b/i;

/**
 * People who spoke in a meeting count as being in it, even when they were not on the
 * calendar invite (someone forwarded the link, joined late, or dialled in). A speaker
 * label resolves to a person seen on some invite when it equals their name, Fathom's
 * speaker name or their email's local part ("bozenbaugh" → bozenbaugh@triten.com);
 * an ambiguous label goes to the address seen in the most meetings. Labels that
 * resolve to no one stay name-only attendees, so a name search still finds them.
 */
export function withSpeakers(meetings: readonly MeetingMeta[]): MeetingMeta[] {
  type Known = { email: string; name: string | null; domain: string | null; external: boolean; seen: number };
  const byEmail = new Map<string, Known>();
  for (const m of meetings) for (const a of m.attendees) {
    const email = a.email?.toLowerCase();
    if (!email) continue;
    const k = byEmail.get(email) ?? { email, name: null, domain: a.domain ?? email.split('@')[1] ?? null, external: a.external, seen: 0 };
    k.seen++;
    k.name ??= a.name ?? a.speakerName ?? null;
    byEmail.set(email, k);
  }
  const labels = new Map<string, Known[]>();
  const addLabel = (label: string | null | undefined, k: Known): void => {
    const key = label?.trim().toLowerCase();
    if (!key || key.length < 2) return;
    const list = labels.get(key) ?? [];
    if (!list.includes(k)) list.push(k);
    labels.set(key, list);
  };
  for (const m of meetings) for (const a of m.attendees) {
    const k = a.email ? byEmail.get(a.email.toLowerCase()) : undefined;
    if (!k) continue;
    addLabel(a.name, k); addLabel(a.speakerName, k);
  }
  for (const k of byEmail.values()) addLabel(k.email.split('@')[0], k);
  const resolve = (label: string): Known | null => {
    const hits = labels.get(label.trim().toLowerCase());
    return hits?.length ? [...hits].sort((a, b) => b.seen - a.seen || a.email.localeCompare(b.email))[0]! : null;
  };
  return meetings.map(m => {
    if (m.speakers.length === 0) return m;
    const attendees = [...m.attendees];
    const has = (email: string | null, label: string): boolean => attendees.some(a =>
      (email && a.email?.toLowerCase() === email)
      || [a.name, a.speakerName].some(n => n?.trim().toLowerCase() === label.toLowerCase()));
    for (const label of m.speakers) {
      if (NOT_A_PERSON.test(label)) continue;
      const k = resolve(label);
      if (has(k?.email ?? null, label)) continue;
      attendees.push(k
        ? { name: k.name ?? label, email: k.email, domain: k.domain, external: k.external, speakerName: label }
        : { name: label, email: null, domain: null, external: false, speakerName: label });
    }
    return attendees.length === m.attendees.length ? m : { ...m, attendees };
  });
}

/** Every meeting except forgotten ones, oldest first, with transcript speakers counted as attendees. */
export function loadMeetings(db: Db): MeetingMeta[] {
  const speakers = speakersByMeeting(db);
  const rows = db.prepare(`SELECT m.recording_id, m.title, m.url, m.share_url, COALESCE(m.started_at, m.created_at) AS at, m.recorded_by,
      m.attendees_json, m.companies_json, m.fathom_summary, m.status, m.project_id, p.name AS project_name,
      (x.recording_id IS NOT NULL AND x.chunks > 0) AS searchable,
      (SELECT summary_json FROM meeting_extractions e WHERE e.recording_id = m.recording_id ORDER BY created_at DESC, rowid DESC LIMIT 1) AS summary_json
    FROM meetings m LEFT JOIN projects p ON p.id = m.project_id LEFT JOIN ask_indexed x ON x.recording_id = m.recording_id
    WHERE m.status != 'forgotten' ORDER BY at ASC, m.recording_id ASC`).all() as Row[];
  const meetings: MeetingMeta[] = rows.map(r => {
    const summary = parse<{ headline?: unknown; overview?: unknown } | null>(r.summary_json, null);
    const dave = summary && typeof summary.headline === 'string'
      ? `${summary.headline}${typeof summary.overview === 'string' ? ` ${summary.overview}` : ''}` : null;
    return {
      recordingId: String(r.recording_id),
      title: String(r.title),
      at: String(r.at),
      url: str(r.url) ?? str(r.share_url),
      recordedBy: String(r.recorded_by ?? ''),
      attendees: parse<MeetingMeta['attendees']>(r.attendees_json, []).filter(a => a && typeof a === 'object'),
      companies: parse<unknown[]>(r.companies_json, []).filter((c): c is string => typeof c === 'string'),
      fathomSummary: str(r.fathom_summary),
      daveSummary: dave,
      status: String(r.status),
      projectId: str(r.project_id),
      projectName: str(r.project_name),
      searchable: Number(r.searchable) === 1,
      speakers: speakers.get(String(r.recording_id)) ?? [],
    };
  });
  return withSpeakers(meetings);
}

/** Personal mail providers are people, not companies. */
const PERSONAL_DOMAINS = new Set(['gmail.com', 'googlemail.com', 'outlook.com', 'hotmail.com', 'live.com', 'msn.com', 'yahoo.com', 'ymail.com',
  'icloud.com', 'me.com', 'mac.com', 'aol.com', 'proton.me', 'protonmail.com', 'gmx.com', 'gmx.de', 'hey.com', 'fastmail.com', 'zoho.com', 'yandex.com', 'mail.com']);

/** Companies a meeting is with: Fathom CRM names first, then external attendee domains. */
export function companiesOf(m: Pick<MeetingMeta, 'companies' | 'attendees'>): string[] {
  const out = [...m.companies];
  for (const a of m.attendees) {
    if (!a.external || !a.domain) continue;
    const domain = a.domain.toLowerCase();
    if (PERSONAL_DOMAINS.has(domain)) continue;
    const root = norm(domain.split('.')[0] ?? '');
    // "acme.com" is the same company as the CRM's "Acme Corp".
    if (out.some(c => c.toLowerCase() === domain || (root.length >= 3 && norm(c).startsWith(root)))) continue;
    out.push(domain);
  }
  return out;
}

function matchesCompany(m: MeetingMeta, wanted: string): boolean {
  const w = wanted.trim().toLowerCase();
  const wn = norm(w);
  if (!wn) return false;
  if (m.companies.some(c => norm(c) === wn)) return true;
  return m.attendees.some(a => {
    if (!a.external || !a.domain) return false;
    const domain = a.domain.toLowerCase();
    return domain === w || norm(domain.split('.')[0] ?? '') === wn || norm(domain) === wn;
  });
}

/** Names an email address appears under across all meetings, so name-only sightings of that person count too. */
function namesByEmail(meetings: readonly MeetingMeta[], emails: readonly string[]): Map<string, Set<string>> {
  const out = new Map(emails.map(e => [e, new Set<string>()]));
  for (const m of meetings) for (const a of m.attendees) {
    const set = a.email ? out.get(a.email.toLowerCase()) : undefined;
    if (!set) continue;
    for (const n of [a.name, a.speakerName]) if (n && n.trim().length >= 3) set.add(n.trim().toLowerCase());
  }
  return out;
}

function matchesParticipant(m: MeetingMeta, wanted: string, aliases: ReadonlySet<string> = new Set()): boolean {
  const w = wanted.trim().toLowerCase();
  if (!w) return false;
  if (m.recordedBy.toLowerCase() === w) return true;
  return m.attendees.some(a => (a.email && a.email.toLowerCase() === w)
    // An attendee without an email, known by one of this person's names.
    || (!a.email && [a.name, a.speakerName].some(n => n && aliases.has(n.trim().toLowerCase())))
    || [a.name, a.speakerName].some(n => n && (n.toLowerCase() === w || (w.length >= 3 && n.toLowerCase().includes(w)))));
}

export type CollectionLike = { id: string; filter: AskFilter; recordingIds: string[] };

/**
 * Meetings matching a filter (AND across fields, OR within one). Collections expand
 * to their explicit meetings plus their own saved filter (one level deep).
 */
export function applyFilter(db: Db, meetings: readonly MeetingMeta[], filter: AskFilter, collections: readonly CollectionLike[] = [], depth = 0): MeetingMeta[] {
  let out = [...meetings];
  const has = (v: readonly unknown[] | undefined): v is readonly string[] => Array.isArray(v) && v.length > 0;
  if (has(filter.recordingIds)) { const ids = new Set(filter.recordingIds); out = out.filter(m => ids.has(m.recordingId)); }
  if (has(filter.companies)) out = out.filter(m => filter.companies!.some(c => matchesCompany(m, c)));
  if (has(filter.projectIds)) { const ids = new Set(filter.projectIds); out = out.filter(m => m.projectId !== null && ids.has(m.projectId)); }
  if (has(filter.participants)) {
    const aliases = namesByEmail(meetings, filter.participants.filter(p => p.includes('@')).map(p => p.trim().toLowerCase()));
    out = out.filter(m => filter.participants!.some(p => matchesParticipant(m, p, aliases.get(p.trim().toLowerCase()))));
  }
  if (filter.from) out = out.filter(m => m.at.slice(0, 10) >= filter.from!);
  if (filter.to) out = out.filter(m => m.at.slice(0, 10) <= filter.to!);
  if (has(filter.collectionIds) && depth === 0) {
    const allowed = new Set<string>();
    for (const c of collections.filter(c => filter.collectionIds!.includes(c.id))) {
      for (const id of c.recordingIds) allowed.add(id);
      if (Object.keys(withoutEmpty(c.filter)).length > 0) for (const m of applyFilter(db, meetings, c.filter, collections, depth + 1)) allowed.add(m.recordingId);
    }
    out = out.filter(m => allowed.has(m.recordingId));
  }
  if (has(filter.topics)) {
    const query = ftsQuery([], filter.topics);
    const hit = query ? meetingsMatching(db, query, out.map(m => m.recordingId)) : new Set<string>();
    const words = filter.topics.map(t => t.toLowerCase());
    out = out.filter(m => hit.has(m.recordingId) || words.some(w => m.title.toLowerCase().includes(w)));
  }
  return out;
}

/** Drops empty fields, so a stored filter stays small and comparable. */
export function withoutEmpty(filter: AskFilter): AskFilter {
  const out: AskFilter = {};
  for (const [k, v] of Object.entries(filter) as [keyof AskFilter, unknown][]) {
    if (Array.isArray(v) ? v.length > 0 : typeof v === 'string' && v !== '') (out as Record<string, unknown>)[k] = v;
  }
  return out;
}

/** A Fathom link that opens the recording at this moment. */
export function playbackUrl(url: string | null, atSeconds: number): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    if (atSeconds > 0) u.searchParams.set('timestamp', String(Math.floor(atSeconds)));
    return u.toString();
  } catch { return null; }
}

export function meetingRef(m: MeetingMeta, ownerEmail: string): AskMeetingRef {
  const people = m.attendees.filter(a => (a.email ?? '').toLowerCase() !== ownerEmail.toLowerCase())
    .map(a => a.name ?? a.speakerName ?? a.email ?? '').filter(Boolean);
  return { recordingId: m.recordingId, title: m.title, at: m.at, companies: companiesOf(m), participants: [...new Set(people)].slice(0, 12), projectName: m.projectName, searchable: m.searchable, url: m.url };
}

/** Meetings for the one-meeting picker, newest first. Every typed word must match the title, a person, a company or the date. */
export function findMeetings(meetings: readonly MeetingMeta[], ownerEmail: string, query: string, limit = 20): AskMeetingRef[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const out: AskMeetingRef[] = [];
  for (let i = meetings.length - 1; i >= 0 && out.length < limit; i--) {
    const m = meetings[i]!;
    const ref = meetingRef(m, ownerEmail);
    const hay = [m.title, m.at.slice(0, 10), ...ref.participants, ...ref.companies, ...m.attendees.map(a => a.email ?? ''), m.projectName ?? ''].join(' ').toLowerCase();
    if (words.every(w => hay.includes(w))) out.push(ref);
  }
  return out;
}

/**
 * People the owner has met, for the address-book style autocomplete. Merged by email
 * (a name seen without an email joins the emailed person with the same name), ranked
 * by how well they match what was typed, then how often and how recently you met.
 */
export function people(meetings: readonly MeetingMeta[], ownerEmail: string, query: string, limit = 8, now = Date.now(), ownerAliases: readonly string[] = []): AskPerson[] {
  const owner = ownerEmail.toLowerCase();
  // You, under any of your names or other addresses, are never a suggestion.
  const mine = new Set(ownerAliases.map(a => a.trim().toLowerCase()).filter(Boolean));
  for (const m of meetings) for (const a of m.attendees) {
    if (a.email?.toLowerCase() !== owner) continue;
    for (const n of [a.name, a.speakerName]) if (n?.trim()) mine.add(n.trim().toLowerCase());
  }
  type Acc = { names: Map<string, number>; email: string | null; ids: Set<string>; lastAt: string; companies: Map<string, number> };
  const byKey = new Map<string, Acc>();
  const nameToEmail = new Map<string, string>();
  const seen = (key: string, email: string | null): Acc => {
    let a = byKey.get(key);
    if (!a) { a = { names: new Map(), email, ids: new Set(), lastAt: '', companies: new Map() }; byKey.set(key, a); }
    return a;
  };
  const record = (m: MeetingMeta, name: string | null, email: string | null, domain: string | null) => {
    const e = email?.toLowerCase() ?? null;
    if (e && e === owner) return;
    const n = name?.trim() || null;
    if (n && mine.has(n.toLowerCase())) return;
    const key = e ?? (n ? `name:${n.toLowerCase()}` : null);
    if (!key) return;
    const a = seen(key, e);
    if (n && n.toLowerCase() !== e) a.names.set(n, (a.names.get(n) ?? 0) + 1);
    if (n && e) nameToEmail.set(n.toLowerCase(), e);
    a.ids.add(m.recordingId);
    if (m.at > a.lastAt) a.lastAt = m.at;
    const company = m.companies[0] ?? (domain && !PERSONAL_DOMAINS.has(domain.toLowerCase()) ? domain.toLowerCase() : null);
    if (company) a.companies.set(company, (a.companies.get(company) ?? 0) + 1);
  };
  for (const m of meetings) {
    for (const a of m.attendees) record(m, a.name ?? a.speakerName, a.email, a.domain);
    if (m.recordedBy && m.recordedBy.toLowerCase() !== owner) record(m, null, m.recordedBy, m.recordedBy.split('@')[1] ?? null);
  }
  // A name seen only without an email belongs to the emailed person with that name.
  for (const [key, a] of [...byKey]) {
    if (!key.startsWith('name:')) continue;
    const email = nameToEmail.get(key.slice(5));
    const target = email ? byKey.get(email) : undefined;
    if (!target) continue;
    for (const id of a.ids) target.ids.add(id);
    for (const [n, c] of a.names) target.names.set(n, (target.names.get(n) ?? 0) + c);
    if (a.lastAt > target.lastAt) target.lastAt = a.lastAt;
    byKey.delete(key);
  }
  const q = query.trim().toLowerCase();
  const out: (AskPerson & { score: number })[] = [];
  for (const [key, a] of byKey) {
    const name = [...a.names].sort((x, y) => y[1] - x[1] || y[0].length - x[0].length)[0]?.[0] ?? a.email ?? key.slice(5);
    let match = 0;
    if (q) {
      const n = name.toLowerCase();
      const e = a.email ?? '';
      const words = n.split(/[\s.\-_'’]+/).filter(Boolean);
      if (n === q || e === q) match = 100;
      else if (n.startsWith(q) || e.startsWith(q)) match = 70;
      else if (words.some(w => w.startsWith(q)) || e.split(/[@.\-_]/).some(p => p.startsWith(q))) match = 55;
      else if (q.includes(' ') && q.split(/\s+/).every(part => words.some(w => w.startsWith(part)))) match = 50;
      else if (n.includes(q) || e.includes(q)) match = 25;
      else continue;
    }
    const days = Math.max(0, (now - Date.parse(a.lastAt)) / 86_400_000);
    const score = match + Math.log2(1 + a.ids.size) * 8 + Math.max(0, 20 - days / 9);
    const companies = [...a.companies].sort((x, y) => y[1] - x[1]).map(([c]) => c).slice(0, 2);
    out.push({ key: a.email ?? name, name, email: a.email, meetings: a.ids.size, lastAt: a.lastAt, companies, score });
  }
  return out.sort((x, y) => y.score - x.score || y.lastAt.localeCompare(x.lastAt) || x.name.localeCompare(y.name))
    .slice(0, Math.min(Math.max(1, limit), 50)).map(({ score: _s, ...p }) => p);
}

export function facets(meetings: readonly MeetingMeta[], ownerEmail: string, collections: readonly { id: string; name: string; meetings: number }[]): AskFacets {
  const companies = new Map<string, { name: string; meetings: number }>();
  const projects = new Map<string, { id: string; name: string; meetings: number }>();
  const people = new Map<string, { name: string; email: string | null; meetings: number }>();
  const owner = ownerEmail.toLowerCase();
  for (const m of meetings) {
    for (const c of companiesOf(m)) {
      const key = c.toLowerCase();
      const e = companies.get(key) ?? { name: c, meetings: 0 };
      e.meetings++; companies.set(key, e);
    }
    if (m.projectId) { const e = projects.get(m.projectId) ?? { id: m.projectId, name: m.projectName ?? m.projectId, meetings: 0 }; e.meetings++; projects.set(m.projectId, e); }
    const seen = new Set<string>();
    for (const a of m.attendees) {
      if (a.email && a.email.toLowerCase() === owner) continue;
      const key = (a.email ?? a.name ?? '').toLowerCase();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      const e = people.get(key) ?? { name: a.name ?? a.speakerName ?? a.email ?? key, email: a.email, meetings: 0 };
      e.meetings++; people.set(key, e);
    }
  }
  const top = <T extends { meetings: number; name: string }>(m: Map<string, T>, n: number): T[] => [...m.values()].sort((a, b) => b.meetings - a.meetings || a.name.localeCompare(b.name)).slice(0, n);
  return {
    companies: top(companies, 300),
    projects: top(projects, 200),
    participants: top(people, 500),
    collections: [...collections],
    range: { from: meetings[0]?.at ?? null, to: meetings.at(-1)?.at ?? null },
  };
}

/* ------------------------------------------------------------------------------------------------ */
/* Evidence                                                                                          */

/** Total evidence sent per answer. Fits comfortably in one fast call with room for history and the answer. */
export const EVIDENCE_BYTES = 60_000;
const SUMMARY_SHARE = 0.25;
const ITEM_SHARE = 0.25;
const SUMMARY_CHARS = 500;
const CHUNK_TEXT_CHARS = 1_400;

type ItemRow = { recordingId: string; kind: string; text: string; quote: string; at: number; speaker: string; status: string; due: string | null; strength: string | null };

type Piece = Omit<AskSource, 'ref'> & { body: string; score: number };

export type Evidence = {
  sources: AskSource[];
  /** The evidence block exactly as sent to the model, grouped by meeting in time order. */
  text: string;
  coverage: AskCoverage;
};

const ITEM_KINDS_BY_MODE: Partial<Record<AskMode, string[]>> = {
  decisions: ['decision'],
  commitments: ['commitment'],
  questions: ['pain_point', 'suggestion'],
  relationship: ['pain_point', 'suggestion', 'commitment'],
  prep: ['commitment', 'decision', 'pain_point', 'suggestion'],
  timeline: ['decision', 'commitment'],
};
const SUMMARY_MODES = new Set<AskMode>(['synthesis', 'timeline', 'themes', 'prep', 'relationship', 'auto']);

function loadItems(db: Db, ids: readonly string[]): ItemRow[] {
  if (ids.length === 0) return [];
  return (db.prepare(`SELECT recording_id, kind, text, quote, at_seconds, speaker, status, due_date, strength FROM meeting_items
    WHERE recording_id IN (SELECT value FROM json_each(?)) ORDER BY recording_id, at_seconds`).all(JSON.stringify(ids)) as Row[])
    .map(r => ({ recordingId: String(r.recording_id), kind: String(r.kind), text: String(r.text), quote: String(r.quote), at: Number(r.at_seconds),
      speaker: String(r.speaker), status: String(r.status), due: str(r.due_date), strength: str(r.strength) }));
}

/** Evenly spread picks across a chronological list (keeps first and last). */
function spread<T>(list: readonly T[], n: number): T[] {
  if (list.length <= n) return [...list];
  if (n <= 1) return list.slice(-1);
  const out: T[] = [];
  for (let i = 0; i < n; i++) out.push(list[Math.round((i * (list.length - 1)) / (n - 1))]!);
  return [...new Set(out)];
}

const clip = (s: string, n: number): string => (s.length > n ? `${s.slice(0, Math.floor(n * 0.7))} … ${s.slice(-Math.floor(n * 0.25))}` : s);

export type EvidenceInput = {
  question: string;
  /** The previous user question in this thread, for short follow-ups ("and what about pricing?"). */
  previousQuestion: string | null;
  mode: AskMode;
  scope: readonly MeetingMeta[];
  topics?: readonly string[];
  /** Read-only delivery records to compare against (already rendered lines), optional. */
  delivery?: readonly { projectName: string; line: string }[];
  budget?: number;
};

/**
 * Picks the evidence for one answer: matching transcript excerpts, DAVE's stored
 * meeting items (with their quotes and timestamps) and meeting summaries, inside a
 * fixed byte budget. Deterministic for the same inputs.
 */
export function buildEvidence(db: Db, input: EvidenceInput): Evidence {
  const budget = input.budget ?? EVIDENCE_BYTES;
  const byId = new Map(input.scope.map(m => [m.recordingId, m]));
  const ids = input.scope.map(m => m.recordingId);
  const searchableIds = input.scope.filter(m => m.searchable).map(m => m.recordingId);
  const mode = input.mode;
  let terms = searchTerms(input.question);
  if (terms.length < 3 && input.previousQuestion) terms = [...new Set([...terms, ...searchTerms(input.previousQuestion)])].slice(0, 16);
  const query = ftsQuery(terms, input.topics ?? []);
  let truncated = false;
  const pieces: Piece[] = [];
  let used = 0;
  const add = (p: Piece, cap: number): boolean => {
    const size = Buffer.byteLength(p.body) + 80;
    if (used + size > cap) { truncated = true; return false; }
    used += size;
    pieces.push(p);
    return true;
  };
  const base = (m: MeetingMeta, at: number) => ({ recordingId: m.recordingId, meetingTitle: m.title, meetingAt: m.at, atSeconds: at, time: formatSeconds(at), url: playbackUrl(m.url, at) });

  // 1. Summaries: the broad picture for synthesis, timelines, themes and prep.
  const wantSummaries = SUMMARY_MODES.has(mode) || input.scope.length <= 12 || !query;
  if (wantSummaries) {
    const withSummary = input.scope.filter(m => m.fathomSummary || m.daveSummary);
    const ordered = mode === 'prep' ? withSummary.slice(-15) : spread(withSummary, 40);
    for (const m of ordered) {
      const text = (m.daveSummary ?? m.fathomSummary ?? '').replace(/\s+/g, ' ').trim();
      if (!text) continue;
      add({ ...base(m, 0), speaker: null, kind: 'summary', excerpt: clip(text, SUMMARY_CHARS), body: clip(text, SUMMARY_CHARS), score: 0 }, budget * SUMMARY_SHARE);
    }
  }

  // 2. Stored meeting items: decisions, promises and asks with their exact quotes.
  const kinds = ITEM_KINDS_BY_MODE[mode];
  const items = loadItems(db, ids).filter(i => i.status !== 'dropped' || mode === 'decisions' || mode === 'timeline');
  const termHit = (i: ItemRow): number => terms.reduce((n, t) => n + (`${i.text} ${i.quote}`.toLowerCase().includes(t) ? 1 : 0), 0);
  const chosenItems = items
    .map(i => ({ i, score: (kinds?.includes(i.kind) ? 2 : 0) + termHit(i) }))
    .filter(x => x.score > 0 || (!query && !kinds))
    .sort((a, b) => b.score - a.score || (byId.get(b.i.recordingId)?.at ?? '').localeCompare(byId.get(a.i.recordingId)?.at ?? ''));
  const itemCap = used + budget * ITEM_SHARE;
  for (const { i, score } of chosenItems) {
    const m = byId.get(i.recordingId);
    if (!m) continue;
    const label = i.kind === 'pain_point' ? 'client pain point' : i.kind;
    const status = i.kind === 'commitment' || i.kind === 'pain_point' || i.kind === 'suggestion' ? `, status ${i.status}${i.due ? `, due ${i.due}` : ''}` : '';
    const idea = i.strength === 'tentative' ? ', tentative idea' : '';
    const body = `(${label}${idea}${status}) ${i.text} — quote: "${clip(i.quote, 300)}"`;
    if (!add({ ...base(m, i.at), speaker: i.speaker, kind: i.kind as AskSource['kind'], excerpt: clip(i.quote, 400), body, score: -score }, itemCap)) break;
  }

  // 3. Transcript excerpts: the best matches, a few per meeting first so one long call cannot crowd out the rest.
  let hits: ChunkHit[] = [];
  if (query && searchableIds.length) hits = searchChunks(db, query, searchableIds.length === ids.length && ids.length > 900 ? null : searchableIds, 400).filter(h => byId.has(h.recordingId));
  if (hits.length === 0) {
    // Nothing to search for (or no match): the opening of the most relevant meetings.
    const recent = input.scope.filter(m => m.searchable);
    const picks = mode === 'timeline' || mode === 'themes' ? spread(recent, 10) : recent.slice(-8);
    for (const m of picks) hits.push(...firstChunks(db, m.recordingId, 2));
  }
  const perMeeting = new Map<string, number>();
  const cap = Math.max(2, Math.min(6, Math.ceil(24 / Math.max(1, new Set(hits.map(h => h.recordingId)).size))));
  const deferred: ChunkHit[] = [];
  for (const pass of [0, 1]) {
    for (const h of pass === 0 ? hits : deferred) {
      const n = perMeeting.get(h.recordingId) ?? 0;
      if (pass === 0 && n >= cap) { deferred.push(h); continue; }
      const m = byId.get(h.recordingId)!;
      const text = clip(h.text, CHUNK_TEXT_CHARS);
      const speaker = h.speakers.split(', ')[0] ?? null;
      if (!add({ ...base(m, h.start), speaker, kind: 'transcript', excerpt: text, body: text, score: h.score }, budget)) break;
      perMeeting.set(h.recordingId, n + 1);
    }
  }

  // Grouped by meeting in time order, moments in order: the model reads a timeline, and refs are stable.
  pieces.sort((a, b) => a.meetingAt.localeCompare(b.meetingAt) || a.recordingId.localeCompare(b.recordingId)
    || (a.kind === 'summary' ? -1 : b.kind === 'summary' ? 1 : 0) || a.atSeconds - b.atSeconds);
  const sources: AskSource[] = [];
  const lines: string[] = [];
  let current = '';
  for (const p of pieces) {
    const ref = `E${sources.length + 1}`;
    if (p.recordingId !== current) {
      current = p.recordingId;
      const m = byId.get(p.recordingId)!;
      const people = m.attendees.map(a => `${a.name ?? a.speakerName ?? a.email ?? '?'}${a.external ? ` (${a.domain ?? 'external'})` : ''}`).slice(0, 10).join('; ');
      const companies = companiesOf(m);
      lines.push('', `## ${m.at.slice(0, 10)} — ${m.title}${companies.length ? ` — with ${companies.join(', ')}` : ''}${m.projectName ? ` — project ${m.projectName}` : ''}`, `Attendees: ${people || 'unknown'}`);
    }
    const who = p.speaker ? ` ${p.speaker}` : '';
    lines.push(p.kind === 'summary' ? `[${ref}] Meeting summary: ${p.body}` : `[${ref}] ${p.time}${who}: ${p.body}`);
    const { body: _b, score: _s, ...source } = p;
    sources.push({ ref, ...source });
  }
  if (input.delivery?.length) {
    lines.push('', '## DAVE delivery records (read-only, what was actually tracked/delivered)');
    for (const d of input.delivery) {
      const ref = `E${sources.length + 1}`;
      if (used + Buffer.byteLength(d.line) > budget * 1.15) { truncated = true; break; }
      used += Buffer.byteLength(d.line);
      lines.push(`[${ref}] ${d.projectName}: ${d.line}`);
      sources.push({ ref, recordingId: '', meetingTitle: `${d.projectName} (DAVE records)`, meetingAt: '', atSeconds: 0, time: '', speaker: null, excerpt: d.line, kind: 'delivery', url: null });
    }
  }

  const usedMeetings = new Set(sources.filter(s => s.recordingId).map(s => s.recordingId));
  const pending = input.scope.filter(m => !m.searchable && (m.status === 'waiting' || m.status === 'imported' || m.status === 'analyzed' || m.status === 'failed')).length;
  const notes: string[] = [];
  const unsearchable = input.scope.length - searchableIds.length;
  if (unsearchable > 0) notes.push(`${unsearchable} meeting${unsearchable === 1 ? ' has' : 's have'} no searchable transcript (still syncing, skipped or unavailable).`);
  if (query && hits.length === 0 && input.scope.length > 0) notes.push('No transcript passage matched the question\'s words; used summaries and the most recent meetings instead.');
  if (truncated) notes.push('More matching material existed than fits in one answer; the strongest matches were used.');
  return {
    sources,
    text: lines.join('\n').trim(),
    coverage: {
      inScope: input.scope.length,
      searchable: searchableIds.length,
      used: usedMeetings.size,
      cited: 0,
      from: input.scope[0]?.at ?? null,
      to: input.scope.at(-1)?.at ?? null,
      pending,
      truncated,
      notes,
    },
  };
}
