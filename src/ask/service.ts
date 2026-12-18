import type { Db } from '../db/index.ts';
import { PlanningFailure, type PlanningInference } from '../providers/openai.ts';
import { modelSettings } from '../providers/model-settings.ts';
import { meetingStore } from '../meetings/store.ts';
import { isRecordingId } from '../meetings/fathom-client.ts';
import { syncAskIndex } from './index.ts';
import { applyFilter, buildEvidence, EVIDENCE_BYTES, facets, findMeetings, loadMeetings, meetingRef, people, withoutEmpty, type CollectionLike, type MeetingMeta } from './retrieve.ts';
import { attachmentSources, fileEvidence, FILE_ID, loadFiles, MAX_ASK_FILES, type AskFileStore } from './files.ts';
import { ASK_SYSTEM, compactHistory, inferMode, userPrompt, validateCitations } from './prompt.ts';
import { askStore, isId, newId, type AskStore } from './store.ts';
import { createExporter, EXPORT_FORMATS, titleOf, type ExportFormat, type ExportResult, type Exporter } from './export.ts';
import { ASK_MODES, type AskCollection, type AskFacets, type AskFilter, type AskFinding, type AskLibraryStatus, type AskMeetingRef, type AskMessage, type AskPerson, type AskMode, type AskScope, type AskStreamEvent, type AskThread, type AskThreadSummary } from './types.ts';

export class AskError extends Error {
  statusCode: 400 | 404 | 409 | 503;
  constructor(statusCode: 400 | 404 | 409 | 503, message: string) { super(message); this.statusCode = statusCode; }
}

export type AskServiceOptions = {
  inference?: PlanningInference;
  /** Storage-free check that ChatGPT is connected. Fails closed. */
  openAIConnected?: () => boolean;
  /**
   * Restores the saved Keychain ChatGPT connection. Called only when the owner asks a
   * question while disconnected (an explicit action), never in the background.
   */
  restoreOpenAI?: () => Promise<void> | void;
  now?: () => Date;
  /** Bytes of evidence per answer; tests set it low. */
  evidenceBytes?: number;
  /** Where exported PDFs, Word and Markdown files go (the owner's Downloads in the app). Without it, export is unavailable. */
  exporter?: Exporter;
  /** DAVE's document store, for files shared in a chat. Without it, attachments are refused. */
  files?: AskFileStore;
};

const MODES = new Set<string>(['auto', ...ASK_MODES.map(m => m.id)]);
const MAX_QUESTION = 4_000;
const NEW_CHAT = 'New chat';
const NARROW_EVIDENCE_BYTES = 28_000;
const BROAD_MODES = new Set<AskMode>(['synthesis', 'timeline', 'themes', 'prep', 'relationship']);

/** Validates a filter from the browser. Unknown fields are refused; values are trimmed and capped. */
export function parseFilter(value: unknown): AskFilter {
  if (value === undefined || value === null) return {};
  if (typeof value !== 'object' || Array.isArray(value)) throw new AskError(400, 'Invalid filter');
  const allowed = ['companies', 'projectIds', 'participants', 'topics', 'from', 'to', 'collectionIds', 'recordingIds'];
  const v = value as Record<string, unknown>;
  if (Object.keys(v).some(k => !allowed.includes(k))) throw new AskError(400, 'Invalid filter');
  const list = (key: string, check: (s: string) => boolean = s => s.length <= 200): string[] | undefined => {
    const raw = v[key];
    if (raw === undefined || raw === null) return undefined;
    if (!Array.isArray(raw) || raw.length > 100) throw new AskError(400, `Invalid ${key}`);
    const out: string[] = [];
    for (const x of raw) {
      if (typeof x !== 'string') throw new AskError(400, `Invalid ${key}`);
      const s = x.replace(/\s+/g, ' ').trim();
      if (!s) continue;
      if (!check(s)) throw new AskError(400, `Invalid ${key}`);
      if (!out.includes(s)) out.push(s);
    }
    return out;
  };
  const date = (key: 'from' | 'to'): string | null | undefined => {
    const raw = v[key];
    if (raw === undefined || raw === null || raw === '') return undefined;
    if (typeof raw !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(raw) || Number.isNaN(Date.parse(`${raw}T00:00:00Z`))) throw new AskError(400, 'Dates must be YYYY-MM-DD');
    return raw;
  };
  return withoutEmpty({
    companies: list('companies'),
    projectIds: list('projectIds', s => /^[a-zA-Z0-9_-]{1,200}$/.test(s)),
    participants: list('participants'),
    topics: list('topics', s => s.length <= 120),
    from: date('from'),
    to: date('to'),
    collectionIds: list('collectionIds', s => isId('ac', s)),
    recordingIds: list('recordingIds', s => isRecordingId(s)),
  });
}

const text = (value: unknown, field: string, max: number, min = 1): string => {
  if (typeof value !== 'string') throw new AskError(400, `${field} must be text`);
  const t = value.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').trim();
  if (t.length < min || t.length > max) throw new AskError(400, `${field} must be ${min} to ${max} characters`);
  return t;
};
const tags = (value: unknown): string[] => {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 20 || value.some(t => typeof t !== 'string' || t.length > 40)) throw new AskError(400, 'Up to 20 tags of 40 characters');
  return [...new Set((value as string[]).map(t => t.trim()).filter(Boolean))];
};

/** "12 Mar 2026" in UTC, stable for tests. */
const day = (iso: string): string => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

type Row = Record<string, unknown>;

/**
 * Read-only delivery facts for the projects in scope: DAVE's tracked plan items and the
 * status of promises found in meetings. Used only when the user asks to compare.
 */
export function deliveryLines(db: Db, projectIds: readonly string[], limitPerProject = 40): { projectName: string; line: string }[] {
  if (projectIds.length === 0) return [];
  const names = new Map((db.prepare('SELECT id, name FROM projects WHERE id IN (SELECT value FROM json_each(?))').all(JSON.stringify(projectIds)) as Row[])
    .map(r => [String(r.id), String(r.name)]));
  const out: { projectName: string; line: string }[] = [];
  for (const id of projectIds.slice(0, 8)) {
    const name = names.get(id) ?? id;
    const items = db.prepare(`SELECT kind, title, status, evidence_state, due_date, updated_at FROM intel_items WHERE project_id = ?
      AND status != 'obsolete' ORDER BY CASE status WHEN 'open' THEN 0 WHEN 'in_progress' THEN 1 ELSE 2 END, updated_at DESC LIMIT ?`).all(id, limitPerProject) as Row[];
    for (const r of items) {
      out.push({ projectName: name, line: `Plan ${String(r.kind)} "${String(r.title)}" — status ${String(r.status)}, evidence ${String(r.evidence_state).replace(/_/g, ' ')}${r.due_date ? `, due ${String(r.due_date)}` : ''} (updated ${String(r.updated_at).slice(0, 10)})` });
    }
    const work = db.prepare(`SELECT kind, outcome, title, at FROM work_events WHERE project_id = ? ORDER BY at DESC LIMIT 15`).all(id) as Row[];
    for (const r of work) out.push({ projectName: name, line: `Work ${String(r.kind).replace(/_/g, ' ')} (${String(r.outcome)}) on ${String(r.at).slice(0, 10)}: ${String(r.title).slice(0, 200)}` });
  }
  return out;
}

export function createAskService(db: Db, options: AskServiceOptions = {}) {
  const store: AskStore = askStore(db);
  const meetings = meetingStore(db);
  const now = options.now ?? (() => new Date());
  const running = new Map<string, AbortController>();
  let restoreTried = false;
  const closing = new AbortController();

  const ownerEmail = (): string => meetings.settings().fathomEmail;
  const openAIConnected = (): boolean => { try { return options.openAIConnected?.() ?? false; } catch { return false; } };
  const index = (): void => { try { syncAskIndex(db, now().toISOString()); } catch { /* search falls back to what is indexed */ } };
  const collectionsLike = (): CollectionLike[] => store.collections().map(c => ({ id: c.id, filter: c.filter, recordingIds: c.recordingIds }));
  const scopeOf = (all: readonly MeetingMeta[], filter: AskFilter): MeetingMeta[] => applyFilter(db, all, filter, collectionsLike());
  const countCollection = (all: readonly MeetingMeta[]) => (c: AskCollection): number => scopeOf(all, { collectionIds: [c.id] }).length;
  const thread = (id: string): AskThread => {
    const t = isId('at', id) ? store.thread(id) : null;
    if (!t) throw new AskError(404, 'Unknown chat');
    return t;
  };

  return {
    store,
    /** Brings the search index up to date. Called after meetings change and before each answer. */
    index,

    /**
     * Opening Ask meetings is the owner's own action: restore the saved ChatGPT connection
     * once (Keychain read, no sign-in), so the page does not claim it is disconnected.
     */
    async status(): Promise<AskLibraryStatus> {
      if (!restoreTried && options.inference && options.restoreOpenAI && !openAIConnected()) {
        restoreTried = true;
        try { await options.restoreOpenAI(); } catch { /* shown as not connected */ }
      }
      const counts = db.prepare(`SELECT COUNT(*) AS meetings,
          SUM(CASE WHEN x.chunks > 0 THEN 1 ELSE 0 END) AS searchable,
          SUM(CASE WHEN m.status = 'waiting' THEN 1 ELSE 0 END) AS waiting,
          MIN(COALESCE(m.started_at, m.created_at)) AS oldest
        FROM meetings m LEFT JOIN ask_indexed x ON x.recording_id = m.recording_id WHERE m.status != 'forgotten'`).get() as Row;
      const lib = meetings.libraryState();
      return {
        connected: !!meetings.settings().connectedAt,
        openAIConnected: openAIConnected(),
        meetings: Number(counts.meetings ?? 0),
        searchable: Number(counts.searchable ?? 0),
        waiting: Number(counts.waiting ?? 0),
        backfill: { done: lib.backfillDoneAt !== null, lastRunAt: lib.lastRunAt, error: lib.lastError, oldest: typeof counts.oldest === 'string' ? counts.oldest : null },
      };
    },

    facets(): AskFacets {
      index();
      const all = loadMeetings(db);
      const cols = store.collections(countCollection(all)).map(c => ({ id: c.id, name: c.name, meetings: c.meetingCount }));
      return facets(all, ownerEmail(), cols);
    },

    /** Name or email autocomplete over everyone in the meeting library. Reads only. */
    people(query: unknown, limit: unknown): AskPerson[] {
      const q = typeof query === 'string' ? query.slice(0, 100) : '';
      const n = typeof limit === 'string' && /^\d{1,2}$/.test(limit) ? Number(limit) : 8;
      index();
      return people(loadMeetings(db), ownerEmail(), q, n, now().getTime(), meetings.settings().nameAliases);
    },

    /** Meeting search for "Ask about one meeting". Reads only. */
    meetings(query: unknown, limit: unknown): AskMeetingRef[] {
      const q = typeof query === 'string' ? query.slice(0, 100) : '';
      const n = typeof limit === 'string' && /^\d{1,2}$/.test(limit) ? Math.max(1, Number(limit)) : 20;
      return findMeetings(loadMeetings(db), ownerEmail(), q, n);
    },

    scope(filterInput: unknown): AskScope {
      index();
      const scope = scopeOf(loadMeetings(db), parseFilter(filterInput));
      const owner = ownerEmail();
      return {
        meetings: [...scope].reverse().slice(0, 200).map(m => meetingRef(m, owner)),
        total: scope.length,
        searchable: scope.filter(m => m.searchable).length,
        waiting: scope.filter(m => m.status === 'waiting').length,
        from: scope[0]?.at ?? null,
        to: scope.at(-1)?.at ?? null,
      };
    },

    threads(): AskThreadSummary[] { return store.threads(); },
    thread,
    createThread(body: { title?: unknown; filter?: unknown }): AskThread {
      const title = body.title === undefined ? NEW_CHAT : text(body.title, 'Title', 200);
      return store.createThread(title, parseFilter(body.filter), now().toISOString());
    },
    updateThread(id: string, body: { title?: unknown; filter?: unknown; pinned?: unknown }): AskThreadSummary {
      thread(id);
      if (body.pinned !== undefined && typeof body.pinned !== 'boolean') throw new AskError(400, 'Pinned must be true or false');
      return store.updateThread(id, {
        ...(body.title !== undefined ? { title: text(body.title, 'Title', 200) } : {}),
        ...(body.filter !== undefined ? { filter: parseFilter(body.filter) } : {}),
        ...(body.pinned !== undefined ? { pinned: body.pinned as boolean } : {}),
      }, now().toISOString())!;
    },
    deleteThread(id: string): void {
      thread(id);
      running.get(id)?.abort();
      store.deleteThread(id);
    },
    cancel(id: string): void {
      thread(id);
      running.get(id)?.abort();
    },
    isRunning: (id: string): boolean => running.has(id),

    /**
     * Answers one question in a thread, streaming events to `emit`. Asking is the
     * consent to send the matching excerpts (never whole transcripts beyond the
     * evidence budget) to the owner's ChatGPT connection. Validation errors throw
     * before anything is stored; everything after `start` is persisted.
     */
    async ask(threadId: string, body: { text?: unknown; mode?: unknown; filter?: unknown; reconcile?: unknown; attachments?: unknown }, emit: (event: AskStreamEvent) => void): Promise<AskMessage> {
      const t = thread(threadId);
      const question = text(body.text, 'Question', MAX_QUESTION);
      if (body.mode !== undefined && (typeof body.mode !== 'string' || !MODES.has(body.mode))) throw new AskError(400, 'Unknown answer style');
      if (body.reconcile !== undefined && typeof body.reconcile !== 'boolean') throw new AskError(400, 'Compare must be true or false');
      const filter = body.filter === undefined ? t.filter : parseFilter(body.filter);
      if (body.attachments !== undefined && (!Array.isArray(body.attachments) || body.attachments.length > MAX_ASK_FILES || body.attachments.some(a => typeof a !== 'string' || !FILE_ID.test(a)))) throw new AskError(400, 'Invalid attachments');
      const attached = [...new Set((body.attachments ?? []) as string[])];
      if (attached.length && !options.files) throw new AskError(400, 'Files are not available here');
      if (running.has(threadId)) throw new AskError(409, 'This chat is still answering. Stop it or wait.');
      const controller = new AbortController();
      running.set(threadId, controller);
      const started = now();
      try {
        const mode: AskMode = body.mode && body.mode !== 'auto' ? body.mode as AskMode : inferMode(question);
        const reconcile = body.reconcile === true;
        index();
        const all = loadMeetings(db);
        const scope = scopeOf(all, filter);
        const previous = [...t.messages].reverse().find(m => m.role === 'user')?.content ?? null;
        const projects = filter.projectIds?.length ? filter.projectIds : [...new Set(scope.map(m => m.projectId).filter((p): p is string => !!p))].slice(-5);
        // Files shared earlier in this chat stay part of it: follow-ups can ask about them too. Newest first wins the cap.
        const earlier = t.messages.filter(m => m.role === 'user').flatMap(m => m.sources.filter(s => s.kind === 'file' && s.documentId).map(s => s.documentId!));
        const fileIds = [...new Set([...attached, ...[...earlier].reverse()])].slice(0, MAX_ASK_FILES);
        const files = fileIds.length && options.files ? await loadFiles(options.files, fileIds) : [];
        const thisTurn = files.filter(f => attached.includes(f.id));
        if (attached.length && thisTurn.length === 0) throw new AskError(404, 'DAVE could not find the attached file. Attach it again.');
        const evidenceBudget = options.evidenceBytes ?? (BROAD_MODES.has(mode) || reconcile ? EVIDENCE_BYTES : NARROW_EVIDENCE_BYTES);
        // With files attached, they get up to half the budget; meetings keep the rest.
        const fileBudget = files.length ? Math.max(Math.floor(EVIDENCE_BYTES / 2), Math.floor(evidenceBudget / 2)) : 0;
        const meetingEvidence = buildEvidence(db, {
          question, previousQuestion: previous, mode, scope, topics: filter.topics ?? [],
          delivery: reconcile ? deliveryLines(db, projects) : [],
          // Narrow questions get a smaller, sharper evidence set: faster first words, less to read.
          budget: evidenceBudget,
        });
        const fromFiles = files.length ? fileEvidence(files, { question, previousQuestion: previous, firstRef: meetingEvidence.sources.length + 1, budget: fileBudget }) : null;
        const evidence = fromFiles ? {
          sources: [...meetingEvidence.sources, ...fromFiles.sources],
          text: [meetingEvidence.text, fromFiles.text].filter(Boolean).join('\n\n'),
          coverage: { ...meetingEvidence.coverage, truncated: meetingEvidence.coverage.truncated || fromFiles.truncated,
            notes: [`Includes ${files.length} shared file${files.length === 1 ? '' : 's'}: ${files.map(f => f.name).join(', ')}.`, ...fromFiles.notes, ...meetingEvidence.coverage.notes] },
        } : meetingEvidence;
        const at = started.toISOString();
        const userMessage = store.addMessage({ threadId, role: 'user', content: question, mode, filter, sources: attachmentSources(thisTurn), coverage: null, invalidRefs: [], reconciled: reconcile, status: 'complete', error: null, createdAt: at, elapsedMs: null });
        store.updateThread(threadId, { filter, ...(t.title === NEW_CHAT && t.messages.length === 0 ? { title: question.replace(/\s+/g, ' ').slice(0, 80) } : {}) }, at);
        const assistantId = newId('am');
        emit({ type: 'start', userMessage, assistantId, sources: evidence.sources, coverage: evidence.coverage });

        const finish = (content: string, status: AskMessage['status'], error: string | null): AskMessage => {
          const checked = validateCitations(content, evidence.sources);
          const coverage = { ...evidence.coverage, cited: new Set(checked.cited.map(s => s.recordingId).filter(Boolean)).size };
          return store.addMessage({ id: assistantId, threadId, role: 'assistant', content: checked.content, mode, filter, sources: checked.cited, coverage,
            invalidRefs: checked.invalid, reconciled: reconcile, status, error, createdAt: now().toISOString(), elapsedMs: now().getTime() - started.getTime() });
        };

        if (evidence.sources.length === 0) {
          // Nothing to ground an answer in: say so without calling the model.
          const why = scope.length === 0
            ? (all.length === 0 ? 'There are no meetings yet. Connect Fathom in Connections and DAVE will import your meeting history.' : 'No meetings match these filters. Widen the filters or clear them to search everything.')
            : `None of the ${scope.length} meeting${scope.length === 1 ? '' : 's'} in scope has a searchable transcript yet. They will become searchable as Fathom transcripts arrive.`;
          const message = finish(why, 'complete', null);
          emit({ type: 'done', message });
          return message;
        }
        if (options.inference && !openAIConnected() && options.restoreOpenAI) {
          try { await options.restoreOpenAI(); } catch { /* reported below as not connected */ }
        }
        if (!options.inference || !openAIConnected()) {
          const message = finish('', 'error', 'Connect ChatGPT in Connections to ask questions.');
          emit({ type: 'error', error: message.error!, message });
          return message;
        }
        const scopeLabel = `${files.length ? `${files.length} shared file${files.length === 1 ? '' : 's'}, ` : ''}${evidence.coverage.used} of ${scope.length} meetings in scope, ${evidence.coverage.from ? day(evidence.coverage.from) : '?'} – ${evidence.coverage.to ? day(evidence.coverage.to) : '?'}`;
        const coverageNote = [
          `${scope.length} meetings match the filters; ${evidence.coverage.searchable} have transcripts; excerpts from ${evidence.coverage.used} are included above.`,
          ...evidence.coverage.notes,
        ].join(' ');
        let streamed = '';
        try {
          const output = await options.inference({
            model: modelSettings(db).get().ask, operationId: assistantId, system: ASK_SYSTEM,
            user: userPrompt({ question, mode, history: compactHistory(t.messages), evidence: evidence.text, coverageNote, today: day(at), scopeLabel }),
            signal: AbortSignal.any([controller.signal, closing.signal]), maxOutputBytes: 48_000, timeoutMs: 180_000,
            // One cache key per chat: follow-ups reuse the cached system prompt and history.
            cacheKey: `ask-${threadId.slice(3)}`,
            onText: (delta) => { streamed += delta; emit({ type: 'delta', text: delta }); },
          });
          const message = finish(output, 'complete', null);
          emit({ type: 'done', message });
          return message;
        } catch (error) {
          const code = error instanceof PlanningFailure ? error.code : 'provider_error';
          const cancelled = code === 'cancelled' || controller.signal.aborted;
          const why = cancelled ? 'Stopped.' : code === 'connection_required' ? 'Connect ChatGPT again in Connections.'
            : code === 'timeout' ? 'The answer took too long. Try a narrower question or filter.'
            : code === 'provider_restricted' ? 'ChatGPT refused or rate-limited the request. Try again in a minute.'
            : code === 'output_limit' ? 'The answer was too long. Ask for a narrower part.'
            : code === 'input_limit' ? 'Too much material for one answer. Narrow the filters.' : 'ChatGPT could not answer. Try again.';
          const message = finish(streamed, cancelled ? 'cancelled' : 'error', why);
          emit({ type: 'error', error: why, message });
          return message;
        }
      } finally {
        running.delete(threadId);
      }
    },

    collections(): AskCollection[] { return store.collections(countCollection(loadMeetings(db))); },
    saveCollection(id: string | null, body: { name?: unknown; description?: unknown; filter?: unknown; recordingIds?: unknown }): AskCollection {
      const current = id ? (isId('ac', id) ? store.collection(id) : null) : null;
      if (id && !current) throw new AskError(404, 'Unknown collection');
      const name = body.name === undefined && current ? current.name : text(body.name, 'Name', 120);
      const description = body.description === undefined ? current?.description ?? '' : text(body.description, 'Description', 1000, 0);
      let filter = body.filter === undefined ? current?.filter ?? {} : parseFilter(body.filter);
      // A collection never contains itself or other collections: keeps resolution one level deep.
      if (filter.collectionIds) { const { collectionIds: _c, ...rest } = filter; filter = rest; }
      let recordingIds = current?.recordingIds ?? [];
      if (body.recordingIds !== undefined) {
        if (!Array.isArray(body.recordingIds) || body.recordingIds.length > 2000 || body.recordingIds.some(r => !isRecordingId(r))) throw new AskError(400, 'Invalid meetings');
        recordingIds = [...new Set(body.recordingIds as string[])];
      }
      if (Object.keys(filter).length === 0 && recordingIds.length === 0) throw new AskError(400, 'A collection needs a filter or at least one meeting');
      const saved = store.saveCollection({ ...(id ? { id } : {}), name, description, filter, recordingIds }, now().toISOString());
      return { ...saved, meetingCount: countCollection(loadMeetings(db))(saved) };
    },
    deleteCollection(id: string): void {
      if (!isId('ac', id) || !store.deleteCollection(id)) throw new AskError(404, 'Unknown collection');
    },

    /**
     * Turns an answer, a saved finding or a whole chat into a PDF, Word or Markdown file
     * the owner can send. Writes only into the export folder; never overwrites.
     */
    exportDocument(body: { kind?: unknown; id?: unknown; format?: unknown; title?: unknown }): ExportResult {
      if (!options.exporter) throw new AskError(503, 'Export is not available here');
      if (typeof body.format !== 'string' || !EXPORT_FORMATS.includes(body.format as ExportFormat)) throw new AskError(400, 'Choose pdf, docx or md');
      const format = body.format as ExportFormat;
      const custom = body.title === undefined ? null : text(body.title, 'Title', 120);
      if (body.kind === 'message') {
        const message = isId('am', body.id) ? store.message(body.id) : null;
        if (!message || message.role !== 'assistant' || !message.content) throw new AskError(404, 'Unknown answer');
        const all = store.messages(message.threadId);
        const question = [...all.slice(0, all.findIndex(m => m.id === message.id))].reverse().find(m => m.role === 'user')?.content ?? null;
        const title = custom ?? titleOf(message.content, question ?? 'Meeting notes');
        return options.exporter.write({ title, format, sections: [{ markdown: message.content, sources: message.sources }] });
      }
      if (body.kind === 'finding') {
        const finding = isId('af', body.id) ? store.finding(body.id) : null;
        if (!finding) throw new AskError(404, 'Unknown finding');
        return options.exporter.write({ title: custom ?? finding.title, format, sections: [{ markdown: finding.body, sources: finding.sources }] });
      }
      if (body.kind === 'thread') {
        const t = typeof body.id === 'string' ? thread(body.id) : null;
        if (!t) throw new AskError(404, 'Unknown chat');
        const sections = t.messages.flatMap((m, i) => {
          if (m.role !== 'assistant' || m.status !== 'complete' || !m.content) return [];
          const q = [...t.messages.slice(0, i)].reverse().find(x => x.role === 'user')?.content ?? null;
          return [{ question: q, markdown: m.content, sources: m.sources }];
        });
        if (!sections.length) throw new AskError(409, 'This chat has no answers to export yet');
        return options.exporter.write({ title: custom ?? t.title, format, sections });
      }
      throw new AskError(400, 'Choose message, finding or thread');
    },
    async openExport(body: { name?: unknown; reveal?: unknown }): Promise<void> {
      if (!options.exporter) throw new AskError(503, 'Export is not available here');
      if (typeof body.name !== 'string' || body.name.length > 200) throw new AskError(400, 'Invalid file');
      if (body.reveal !== undefined && typeof body.reveal !== 'boolean') throw new AskError(400, 'Reveal must be true or false');
      let ok = false;
      try { ok = await options.exporter.open(body.name, body.reveal === true); } catch { throw new AskError(503, 'macOS could not open the file'); }
      if (!ok) throw new AskError(404, 'Unknown file');
    },

    findings(): AskFinding[] { return store.findings(); },
    saveFinding(id: string | null, body: { title?: unknown; body?: unknown; messageId?: unknown; tags?: unknown }): AskFinding {
      const at = now().toISOString();
      if (id) {
        const current = isId('af', id) ? store.finding(id) : null;
        if (!current) throw new AskError(404, 'Unknown finding');
        return store.saveFinding({ ...current, id,
          title: body.title === undefined ? current.title : text(body.title, 'Title', 200),
          body: body.body === undefined ? current.body : text(body.body, 'Finding', 50_000),
          tags: body.tags === undefined ? current.tags : tags(body.tags) }, at);
      }
      let message: AskMessage | null = null;
      if (body.messageId !== undefined) {
        message = isId('am', body.messageId) ? store.message(body.messageId) : null;
        if (!message || message.role !== 'assistant') throw new AskError(404, 'Unknown answer');
      }
      const content = body.body === undefined && message ? message.content : text(body.body, 'Finding', 50_000);
      return store.saveFinding({ title: text(body.title, 'Title', 200), body: content, sources: message?.sources ?? [], threadId: message?.threadId ?? null,
        messageId: message?.id ?? null, tags: tags(body.tags) }, at);
    },
    deleteFinding(id: string): void {
      if (!isId('af', id) || !store.deleteFinding(id)) throw new AskError(404, 'Unknown finding');
    },

    /** Stops running answers (they are saved as cancelled). */
    close(): void { closing.abort(); for (const c of running.values()) c.abort(); },
  };
}

export type AskService = ReturnType<typeof createAskService>;
