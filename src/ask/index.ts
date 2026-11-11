import type { Db } from '../db/index.ts';
import { secondsOf } from '../meetings/transcript.ts';
import type { FathomTranscriptEntry } from '../meetings/fathom-client.ts';

/** A searchable window of a transcript: a few consecutive turns. */
export type Chunk = { start: number; end: number; speakers: string; text: string };

/** Chunks stay near this size so one excerpt is a readable moment, not a whole meeting. */
export const CHUNK_CHARS = 900;
/** A chunk never spans more than this many seconds, so its timestamp points at the right moment. */
export const CHUNK_SECONDS = 150;
/** Statuses whose transcript belongs in the index (skipped-by-title and forgotten never do). */
const INDEXED_STATUSES = "('imported','analyzed','failed')";

/** Splits a transcript into chunks of whole turns, "Speaker: text" per line. Pure. */
export function chunkTranscript(entries: readonly FathomTranscriptEntry[]): Chunk[] {
  const chunks: Chunk[] = [];
  let lines: string[] = [];
  let speakers = new Set<string>();
  let start = -1;
  let end = 0;
  let size = 0;
  const flush = (): void => {
    if (lines.length) chunks.push({ start: Math.max(0, start), end, speakers: [...speakers].join(', '), text: lines.join('\n') });
    lines = []; speakers = new Set(); start = -1; size = 0;
  };
  for (const entry of entries) {
    const at = secondsOf(entry.timestamp);
    const text = entry.text.trim();
    if (at === null || !text) continue;
    if (lines.length && (size + text.length > CHUNK_CHARS || at - start > CHUNK_SECONDS)) flush();
    if (start < 0) start = at;
    end = at;
    const speaker = entry.speaker.trim() || 'Unknown speaker';
    speakers.add(speaker);
    // A very long turn is cut, never dropped: the rest still matches through its first part.
    const line = `${speaker}: ${text.length > CHUNK_CHARS * 2 ? `${text.slice(0, CHUNK_CHARS * 2)}…` : text}`;
    lines.push(line);
    size += line.length;
  }
  flush();
  return chunks;
}

type Row = Record<string, unknown>;

/**
 * Brings the search index up to date with stored transcripts: indexes new or changed
 * ones and removes rows for meetings that were forgotten, skipped or deleted.
 * Cheap when nothing changed (one comparison query). Returns how many meetings changed.
 */
export function syncAskIndex(db: Db, now: string, limit = 500): number {
  const stale = db.prepare(`SELECT m.recording_id, m.transcript_hash FROM meetings m
      LEFT JOIN ask_indexed x ON x.recording_id = m.recording_id
    WHERE m.status IN ${INDEXED_STATUSES} AND m.transcript_json IS NOT NULL AND m.transcript_hash IS NOT NULL
      AND (x.transcript_hash IS NULL OR x.transcript_hash != m.transcript_hash)
    LIMIT ?`).all(limit) as Row[];
  const orphans = db.prepare(`SELECT x.recording_id FROM ask_indexed x LEFT JOIN meetings m ON m.recording_id = x.recording_id
    WHERE m.recording_id IS NULL OR m.status NOT IN ${INDEXED_STATUSES} OR m.transcript_json IS NULL`).all() as Row[];
  if (stale.length === 0 && orphans.length === 0) return 0;
  const del = db.prepare('DELETE FROM ask_chunks WHERE recording_id = ?');
  const delIndexed = db.prepare('DELETE FROM ask_indexed WHERE recording_id = ?');
  const insert = db.prepare('INSERT INTO ask_chunks(text, speakers, recording_id, start_s, end_s) VALUES (?,?,?,?,?)');
  const mark = db.prepare('INSERT INTO ask_indexed(recording_id, transcript_hash, chunks, indexed_at) VALUES (?,?,?,?) ON CONFLICT(recording_id) DO UPDATE SET transcript_hash = excluded.transcript_hash, chunks = excluded.chunks, indexed_at = excluded.indexed_at');
  const read = db.prepare('SELECT transcript_json FROM meetings WHERE recording_id = ?');
  db.exec('SAVEPOINT ask_index');
  try {
    for (const o of orphans) { del.run(String(o.recording_id)); delIndexed.run(String(o.recording_id)); }
    for (const s of stale) {
      const id = String(s.recording_id);
      const raw = (read.get(id) as Row | undefined)?.transcript_json;
      let entries: FathomTranscriptEntry[] = [];
      try { const parsed = JSON.parse(String(raw)) as unknown; if (Array.isArray(parsed)) entries = parsed as FathomTranscriptEntry[]; } catch { entries = []; }
      del.run(id);
      const chunks = chunkTranscript(entries.filter(e => e && typeof e.text === 'string' && typeof e.timestamp === 'string' && typeof e.speaker === 'string'));
      for (const c of chunks) insert.run(c.text, c.speakers, id, c.start, c.end);
      mark.run(id, String(s.transcript_hash), chunks.length, now);
    }
    db.exec('RELEASE ask_index');
  } catch (error) {
    db.exec('ROLLBACK TO ask_index; RELEASE ask_index');
    throw error;
  }
  return stale.length + orphans.length;
}

const STOP = new Set(`a about above after again against all am an and any are as at be because been before being below between both but by can
could did do does doing down during each few for from further had has have having he her here hers herself him himself his how i if in into is it its
itself just let me more most my myself no nor not now of off on once only or other our ours ourselves out over own same she should so some such than
that the their theirs them themselves then there these they this those through to too under until up very was we were what when where which while
who whom why will with would you your yours yourself yourselves tell show give get got please summarize summary meeting meetings call calls discussed
discuss talk talked said say says anything everything something across between latest recent recently last next ever also there's what's did didn't
know want wanted need needs help happen happened going think thought really maybe like make made way time times`.split(/\s+/));

/** Search terms from free text: lower-cased words, no stop words, deduplicated, at most 16. */
export function searchTerms(text: string): string[] {
  const out: string[] = [];
  for (const raw of text.toLowerCase().normalize('NFKC').match(/[\p{L}\p{N}][\p{L}\p{N}'’.-]*/gu) ?? []) {
    const word = raw.replace(/['’.-]+$/g, '').replace(/['’]s$/, '');
    if (word.length < 2 || STOP.has(word) || /^\d{1,2}$/.test(word)) continue;
    if (!out.includes(word)) out.push(word);
    if (out.length >= 16) break;
  }
  return out;
}

/** An FTS5 query matching any term (phrases quoted), or null when there is nothing to search for. */
export function ftsQuery(terms: readonly string[], phrases: readonly string[] = []): string | null {
  const quote = (s: string): string => `"${s.replace(/"/g, '""')}"`;
  const parts = [
    ...phrases.map(p => p.trim()).filter(Boolean).map(quote),
    ...terms.filter(Boolean).map(t => `${quote(t)}*`),
  ];
  return parts.length ? parts.join(' OR ') : null;
}

export type ChunkHit = { recordingId: string; start: number; end: number; speakers: string; text: string; score: number };

/** Best-matching chunks inside the given meetings (all meetings when ids is null). Lower score is better (bm25). */
export function searchChunks(db: Db, query: string, ids: readonly string[] | null, limit: number): ChunkHit[] {
  const within = ids ? 'AND recording_id IN (SELECT value FROM json_each(?))' : '';
  try {
    return (db.prepare(`SELECT recording_id, start_s, end_s, speakers, text, bm25(ask_chunks, 1.0, 0.3) AS score FROM ask_chunks
      WHERE ask_chunks MATCH ? ${within} ORDER BY score LIMIT ?`).all(...[query, ...(ids ? [JSON.stringify(ids)] : []), limit]) as Row[])
      .map(r => ({ recordingId: String(r.recording_id), start: Number(r.start_s), end: Number(r.end_s), speakers: String(r.speakers), text: String(r.text), score: Number(r.score) }));
  } catch {
    // A query FTS5 cannot parse finds nothing rather than failing the answer.
    return [];
  }
}

/** Meetings with at least one chunk matching the query. */
export function meetingsMatching(db: Db, query: string, ids: readonly string[] | null): Set<string> {
  const within = ids ? 'AND recording_id IN (SELECT value FROM json_each(?))' : '';
  try {
    return new Set((db.prepare(`SELECT DISTINCT recording_id FROM ask_chunks WHERE ask_chunks MATCH ? ${within}`)
      .all(...[query, ...(ids ? [JSON.stringify(ids)] : [])]) as Row[]).map(r => String(r.recording_id)));
  } catch { return new Set(); }
}

/** The opening chunks of a meeting, in order. */
export function firstChunks(db: Db, recordingId: string, limit: number): ChunkHit[] {
  return (db.prepare(`SELECT recording_id, start_s, end_s, speakers, text FROM ask_chunks WHERE recording_id = ? ORDER BY CAST(start_s AS INTEGER) LIMIT ?`)
    .all(recordingId, limit) as Row[])
    .map(r => ({ recordingId: String(r.recording_id), start: Number(r.start_s), end: Number(r.end_s), speakers: String(r.speakers), text: String(r.text), score: 0 }));
}
