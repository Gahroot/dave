import { randomBytes } from 'node:crypto';
import type { Db } from '../db/index.ts';
import type { AskCollection, AskCoverage, AskFilter, AskFinding, AskMessage, AskMode, AskSource, AskThread, AskThreadSummary } from './types.ts';

type Row = Record<string, unknown>;
const parse = <T>(v: unknown, fallback: T): T => { if (typeof v !== 'string') return fallback; try { return JSON.parse(v) as T; } catch { return fallback; } };
const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);

export const newId = (prefix: 'at' | 'am' | 'ac' | 'af'): string => `${prefix}-${randomBytes(12).toString('hex')}`;
export const isId = (prefix: 'at' | 'am' | 'ac' | 'af', v: unknown): v is string => typeof v === 'string' && new RegExp(`^${prefix}-[0-9a-f]{24}$`).test(v);

const MAX_THREADS = 500;
const MAX_MESSAGES_PER_THREAD = 400;

function mapMessage(r: Row): AskMessage {
  return {
    id: String(r.id), threadId: String(r.thread_id), role: r.role === 'assistant' ? 'assistant' : 'user', content: String(r.content),
    mode: String(r.mode) as AskMode, filter: parse<AskFilter>(r.filter_json, {}), sources: parse<AskSource[]>(r.sources_json, []),
    coverage: parse<AskCoverage | null>(r.coverage_json, null), invalidRefs: parse<string[]>(r.invalid_refs_json, []),
    reconciled: r.reconciled === 1, status: String(r.status) as AskMessage['status'], error: str(r.error),
    createdAt: String(r.created_at), elapsedMs: r.elapsed_ms === null || r.elapsed_ms === undefined ? null : Number(r.elapsed_ms),
  };
}

function mapThread(r: Row): AskThreadSummary {
  return { id: String(r.id), title: String(r.title), filter: parse<AskFilter>(r.filter_json, {}), pinned: r.pinned === 1,
    createdAt: String(r.created_at), updatedAt: String(r.updated_at), messageCount: Number(r.message_count ?? 0) };
}

function mapCollection(r: Row, count: number): AskCollection {
  return { id: String(r.id), name: String(r.name), description: String(r.description), filter: parse<AskFilter>(r.filter_json, {}),
    recordingIds: parse<string[]>(r.recording_ids_json, []), meetingCount: count, createdAt: String(r.created_at), updatedAt: String(r.updated_at) };
}

function mapFinding(r: Row): AskFinding {
  return { id: String(r.id), title: String(r.title), body: String(r.body), sources: parse<AskSource[]>(r.sources_json, []),
    threadId: str(r.thread_id), messageId: str(r.message_id), tags: parse<string[]>(r.tags_json, []), createdAt: String(r.created_at), updatedAt: String(r.updated_at) };
}

/** Ask meetings' own records: threads, messages, collections and findings. Nothing else is written. */
export function askStore(db: Db) {
  const THREAD_SELECT = `SELECT t.*, (SELECT COUNT(*) FROM ask_messages m WHERE m.thread_id = t.id) AS message_count FROM ask_threads t`;
  return {
    threads(): AskThreadSummary[] {
      return (db.prepare(`${THREAD_SELECT} ORDER BY t.pinned DESC, t.updated_at DESC LIMIT ?`).all(MAX_THREADS) as Row[]).map(mapThread);
    },
    thread(id: string): AskThread | null {
      const r = db.prepare(`${THREAD_SELECT} WHERE t.id = ?`).get(id) as Row | undefined;
      if (!r) return null;
      return { ...mapThread(r), messages: this.messages(id) };
    },
    messages(threadId: string): AskMessage[] {
      return (db.prepare('SELECT * FROM ask_messages WHERE thread_id = ? ORDER BY seq').all(threadId) as Row[]).map(mapMessage);
    },
    message(id: string): AskMessage | null {
      const r = db.prepare('SELECT * FROM ask_messages WHERE id = ?').get(id) as Row | undefined;
      return r ? mapMessage(r) : null;
    },
    createThread(title: string, filter: AskFilter, now: string): AskThread {
      const id = newId('at');
      db.prepare('INSERT INTO ask_threads(id, title, filter_json, created_at, updated_at) VALUES (?,?,?,?,?)').run(id, title.slice(0, 200), JSON.stringify(filter), now, now);
      // Oldest unpinned chats beyond the cap go, so storage stays bounded.
      db.prepare(`DELETE FROM ask_threads WHERE id IN (SELECT id FROM ask_threads WHERE pinned = 0 ORDER BY updated_at DESC LIMIT -1 OFFSET ?)`).run(MAX_THREADS);
      return this.thread(id)!;
    },
    updateThread(id: string, patch: { title?: string; filter?: AskFilter; pinned?: boolean }, now: string): AskThreadSummary | null {
      const current = this.thread(id);
      if (!current) return null;
      db.prepare('UPDATE ask_threads SET title = ?, filter_json = ?, pinned = ?, updated_at = ? WHERE id = ?')
        .run((patch.title ?? current.title).slice(0, 200), JSON.stringify(patch.filter ?? current.filter), (patch.pinned ?? current.pinned) ? 1 : 0, now, id);
      return mapThread(db.prepare(`${THREAD_SELECT} WHERE t.id = ?`).get(id) as Row);
    },
    deleteThread(id: string): boolean {
      return Number(db.prepare('DELETE FROM ask_threads WHERE id = ?').run(id).changes) > 0;
    },
    addMessage(m: Omit<AskMessage, 'id'> & { id?: string }): AskMessage {
      const id = m.id ?? newId('am');
      const seq = Number((db.prepare('SELECT COALESCE(MAX(seq), 0) + 1 AS n FROM ask_messages WHERE thread_id = ?').get(m.threadId) as Row).n);
      db.prepare(`INSERT INTO ask_messages(id, thread_id, seq, role, content, mode, filter_json, sources_json, coverage_json, invalid_refs_json,
          reconciled, status, error, elapsed_ms, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
        .run(id, m.threadId, seq, m.role, m.content, m.mode, JSON.stringify(m.filter), JSON.stringify(m.sources), m.coverage ? JSON.stringify(m.coverage) : null,
          JSON.stringify(m.invalidRefs), m.reconciled ? 1 : 0, m.status, m.error, m.elapsedMs, m.createdAt);
      db.prepare('UPDATE ask_threads SET updated_at = ? WHERE id = ?').run(m.createdAt, m.threadId);
      db.prepare(`DELETE FROM ask_messages WHERE thread_id = ? AND id IN (SELECT id FROM ask_messages WHERE thread_id = ? ORDER BY seq DESC LIMIT -1 OFFSET ?)`)
        .run(m.threadId, m.threadId, MAX_MESSAGES_PER_THREAD);
      return this.message(id)!;
    },

    collections(countOf: (c: AskCollection) => number = () => 0): AskCollection[] {
      return (db.prepare('SELECT * FROM ask_collections ORDER BY name COLLATE NOCASE').all() as Row[]).map(r => { const c = mapCollection(r, 0); return { ...c, meetingCount: countOf(c) }; });
    },
    collection(id: string): AskCollection | null {
      const r = db.prepare('SELECT * FROM ask_collections WHERE id = ?').get(id) as Row | undefined;
      return r ? mapCollection(r, 0) : null;
    },
    saveCollection(input: { id?: string; name: string; description: string; filter: AskFilter; recordingIds: string[] }, now: string): AskCollection {
      if (input.id) {
        db.prepare('UPDATE ask_collections SET name = ?, description = ?, filter_json = ?, recording_ids_json = ?, updated_at = ? WHERE id = ?')
          .run(input.name, input.description, JSON.stringify(input.filter), JSON.stringify(input.recordingIds), now, input.id);
        return this.collection(input.id)!;
      }
      const id = newId('ac');
      db.prepare('INSERT INTO ask_collections(id, name, description, filter_json, recording_ids_json, created_at, updated_at) VALUES (?,?,?,?,?,?,?)')
        .run(id, input.name, input.description, JSON.stringify(input.filter), JSON.stringify(input.recordingIds), now, now);
      return this.collection(id)!;
    },
    deleteCollection(id: string): boolean {
      return Number(db.prepare('DELETE FROM ask_collections WHERE id = ?').run(id).changes) > 0;
    },

    findings(): AskFinding[] {
      return (db.prepare('SELECT * FROM ask_findings ORDER BY updated_at DESC LIMIT 1000').all() as Row[]).map(mapFinding);
    },
    finding(id: string): AskFinding | null {
      const r = db.prepare('SELECT * FROM ask_findings WHERE id = ?').get(id) as Row | undefined;
      return r ? mapFinding(r) : null;
    },
    saveFinding(input: { id?: string; title: string; body: string; sources: AskSource[]; threadId: string | null; messageId: string | null; tags: string[] }, now: string): AskFinding {
      if (input.id) {
        db.prepare('UPDATE ask_findings SET title = ?, body = ?, tags_json = ?, updated_at = ? WHERE id = ?').run(input.title, input.body, JSON.stringify(input.tags), now, input.id);
        return this.finding(input.id)!;
      }
      const id = newId('af');
      db.prepare('INSERT INTO ask_findings(id, title, body, sources_json, thread_id, message_id, tags_json, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)')
        .run(id, input.title, input.body, JSON.stringify(input.sources), input.threadId, input.messageId, JSON.stringify(input.tags), now, now);
      return this.finding(id)!;
    },
    deleteFinding(id: string): boolean {
      return Number(db.prepare('DELETE FROM ask_findings WHERE id = ?').run(id).changes) > 0;
    },
  };
}

export type AskStore = ReturnType<typeof askStore>;
