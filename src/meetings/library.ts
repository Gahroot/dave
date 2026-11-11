import { describeFathomFailure, type FathomClient, type FathomFailure } from './fathom-client.ts';
import type { MeetingStore } from './store.ts';
import { transcriptBytes, transcriptHash, wordCount } from './transcript.ts';
import { MIN_TRANSCRIPT_WORDS, OVERLAP_DAYS } from './sync.ts';

/** The first listing reaches back to the start of Fathom history. */
export const LIBRARY_EPOCH = '2015-01-01T00:00:00.000Z';
/** Pages of ten meetings per run: a backfill moves ~60 meetings every five minutes, an incremental pass usually needs one. */
export const LIBRARY_PAGES_PER_RUN = 6;
const DAY_MS = 24 * 60 * 60_000;

export type LibraryStats = { pages: number; listed: number; added: number; transcripts: number };
export type LibraryOutcome = { ran: false; reason: 'unsupported' | 'not_connected' | 'paused' | 'running' } | { ran: true; done: boolean; stats: LibraryStats; error: string | null };

export type LibraryDeps = {
  store: MeetingStore;
  client: FathomClient;
  now: () => Date;
  onChanged?: () => void;
  pagesPerRun?: number;
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
};

function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise(resolve => {
    const done = (): void => { clearTimeout(timer); signal.removeEventListener('abort', done); resolve(); };
    const timer = setTimeout(done, ms);
    signal.addEventListener('abort', done, { once: true });
  });
}

/**
 * Ask meetings' library: everything the Fathom key can see (own, shared and team
 * meetings), with transcripts inline, newest first. Read-only towards Fathom.
 * Library meetings are stored like any meeting but never enter the promise
 * pipeline unless they are the owner's own recordings in the history window
 * (see `analysisQueue`'s scope). The first run backfills all history over
 * several runs; later runs re-list from three days before the last complete listing.
 */
export function createLibrarySync(deps: LibraryDeps) {
  let running: Promise<LibraryOutcome> | null = null;
  let controller: AbortController | null = null;
  const sleep = deps.sleep ?? abortableSleep;
  const pagesPerRun = deps.pagesPerRun ?? LIBRARY_PAGES_PER_RUN;

  const run = async (trigger: 'schedule' | 'manual', signal: AbortSignal): Promise<LibraryOutcome> => {
    const { store, client } = deps;
    if (!client.listLibrary) return { ran: false, reason: 'unsupported' };
    const settings = store.settings();
    if (!settings.connectedAt) return { ran: false, reason: 'not_connected' };
    if (settings.paused && trigger === 'schedule') return { ran: false, reason: 'paused' };
    const state = store.libraryState();
    const started = deps.now().toISOString();
    const since = state.cursor && state.since
      ? state.since
      : state.lastSuccessAt ? new Date(Date.parse(state.lastSuccessAt) - OVERLAP_DAYS * DAY_MS).toISOString() : LIBRARY_EPOCH;
    let cursor = state.cursor && state.since ? state.cursor : null;
    const listStarted = cursor && state.startedAt ? state.startedAt : started;
    const stats: LibraryStats = { pages: 0, listed: 0, added: 0, transcripts: 0 };
    let failure: FathomFailure | null = null;
    let complete = false;
    let changed = false;

    for (let page = 0; page < pagesPerRun; page++) {
      if (signal.aborted) { failure = { kind: 'cancelled' }; break; }
      const result = await client.listLibrary({ createdAfter: since, cursor }, signal);
      if (!result.ok) {
        if (result.error.kind === 'budget') { await sleep(Math.min(Math.max(result.error.retryAfterMs, 1000), 60_000), signal); page--; continue; }
        failure = result.error;
        break;
      }
      stats.pages++;
      const at = deps.now().toISOString();
      const ignore = settings.ignoreWords.map(w => w.trim().toLowerCase()).filter(Boolean);
      store.transaction(() => {
        for (const m of result.value.meetings) {
          stats.listed++;
          const outcome = store.upsertMeeting(m, at);
          if (outcome === 'ignored') continue;
          if (outcome === 'added') {
            stats.added++;
            changed = true;
            const title = `${m.title} ${m.calendarTitle ?? ''}`.toLowerCase();
            const word = ignore.find(w => title.includes(w));
            if (word) store.skipMeeting(m.recordingId, `Title contains "${word}"`, at);
            const ruled = store.matchRule(m);
            if (ruled) store.setMeetingProject(m.recordingId, ruled, 'rule', at);
          }
          store.setLibraryExtras(m.recordingId, { companies: m.companies ?? [], summary: m.summary ?? null }, at);
          const stored = store.meeting(m.recordingId);
          const entries = m.transcript ?? [];
          // Only a meeting still waiting takes the inline transcript; others keep what they have.
          if (stored?.status === 'waiting' && entries.length > 0) {
            const words = wordCount(entries);
            const short = words < MIN_TRANSCRIPT_WORDS;
            store.saveTranscript(m.recordingId, entries, {
              hash: transcriptHash(entries), bytes: transcriptBytes(entries),
              status: short ? 'skipped' : 'imported', skipReason: short ? `Only ${words} words were spoken` : null,
            }, at);
            stats.transcripts++;
            changed = true;
          }
        }
        cursor = result.value.nextCursor;
        store.updateLibraryState({ cursor, since: cursor ? since : null, startedAt: cursor ? listStarted : null });
      });
      if (!cursor) { complete = true; break; }
    }

    const finished = deps.now().toISOString();
    const error = failure && failure.kind !== 'cancelled' ? describeFathomFailure(failure) : null;
    store.updateLibraryState({
      lastRunAt: finished,
      lastError: error,
      ...(complete ? { lastSuccessAt: listStarted, backfillDoneAt: store.libraryState().backfillDoneAt ?? finished } : {}),
    });
    if (changed) deps.onChanged?.();
    return { ran: true, done: complete || store.libraryState().backfillDoneAt !== null, stats, error };
  };

  return {
    sync(trigger: 'schedule' | 'manual'): Promise<LibraryOutcome> {
      if (running) return trigger === 'schedule' ? Promise.resolve({ ran: false, reason: 'running' }) : running;
      controller = new AbortController();
      running = run(trigger, controller.signal).finally(() => { running = null; controller = null; });
      return running;
    },
    isRunning: (): boolean => running !== null,
    cancel(): void { controller?.abort(); },
    async whenIdle(): Promise<void> { if (running) await running.catch(() => undefined); },
  };
}

export type LibrarySync = ReturnType<typeof createLibrarySync>;
