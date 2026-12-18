import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openDb, SCHEMA_VERSION, type Db } from '../src/db/index.ts';
import type { FathomClient, FathomMeeting, FathomTranscriptEntry } from '../src/meetings/fathom-client.ts';
import { createFathomClient } from '../src/meetings/fathom-client.ts';
import { meetingStore, type MeetingStore } from '../src/meetings/store.ts';
import { createLibrarySync, LIBRARY_EPOCH } from '../src/meetings/library.ts';
import { transcriptBytes, transcriptHash } from '../src/meetings/transcript.ts';
import { chunkTranscript, ftsQuery, searchTerms, syncAskIndex } from '../src/ask/index.ts';
import { applyFilter, buildEvidence, loadMeetings, playbackUrl } from '../src/ask/retrieve.ts';
import { compactHistory, inferMode, validateCitations } from '../src/ask/prompt.ts';
import { createAskService, parseFilter, AskError } from '../src/ask/service.ts';
import type { AskStreamEvent, AskSource } from '../src/ask/types.ts';
import type { InferenceRequest } from '../src/providers/openai.ts';
import { PlanningFailure } from '../src/providers/openai.ts';
import { meetingFixture } from './meeting-fixtures.ts';

const T0 = '2026-09-30T12:00:00.000Z';
const line = (t: string, speaker: string, text: string): FathomTranscriptEntry => ({ speaker, email: null, timestamp: t, text });
const filler = (n: number): string => Array.from({ length: n }, (_, i) => `filler${i}`).join(' ');

let home: string;
let db: Db;
let store: MeetingStore;
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'dave-ask-'));
  db = openDb(home);
  store = meetingStore(db);
  store.updateSettings({ fathomEmail: 'dave@studio.dev' }, T0);
  store.setConnectedAt(T0, T0);
});
afterEach(() => { db.close(); fs.rmSync(home, { recursive: true, force: true }); });

/** Stores a meeting with its transcript, as a sync would. */
function seed(id: string, over: Partial<FathomMeeting>, entries: FathomTranscriptEntry[], extras: { companies?: string[]; summary?: string } = {}): void {
  store.upsertMeeting(meetingFixture(id, over), T0);
  store.saveTranscript(id, entries, { hash: transcriptHash(entries), bytes: transcriptBytes(entries), status: 'imported', skipReason: null }, T0);
  store.setLibraryExtras(id, { companies: extras.companies ?? [], summary: extras.summary ?? null }, T0);
}

function seedCorpus(): void {
  seed('101', { title: 'Acme kickoff', startedAt: '2026-03-02T15:00:00.000Z', createdAt: '2026-03-02T16:00:00.000Z' }, [
    line('00:00:05', 'Jane Client', `Welcome everyone. ${filler(10)}`),
    line('00:04:10', 'Jane Client', 'Our budget for the pilot is fifty thousand dollars and pricing must stay under that.'),
    line('00:09:30', 'Dave Owner', 'I will send the proposal by Friday.'),
  ], { companies: ['Acme Corp'] });
  seed('102', { title: 'Acme pricing review', startedAt: '2026-04-10T15:00:00.000Z', createdAt: '2026-04-10T16:00:00.000Z' }, [
    line('00:00:05', 'Jane Client', `Thanks for joining. ${filler(10)}`),
    line('00:12:00', 'Jane Client', 'We changed our mind: the pricing cap is now eighty thousand because the scope grew.'),
  ], { companies: ['Acme Corp'] });
  seed('201', {
    title: 'Globex intro', startedAt: '2026-05-01T15:00:00.000Z', createdAt: '2026-05-01T16:00:00.000Z', recordedBy: 'teammate@studio.dev',
    attendees: [{ name: 'Hank Scorpio', email: 'hank@globex.com', domain: 'globex.com', external: true, speakerName: 'Hank Scorpio' }],
  }, [line('00:02:00', 'Hank Scorpio', 'We want a mobile app for field sales and a dashboard.')]);
}

const fakeInference = (answer: (req: InferenceRequest) => string, calls: InferenceRequest[] = []) => async (req: InferenceRequest): Promise<string> => {
  calls.push(req);
  const text = answer(req);
  for (const part of text.match(/.{1,12}/gs) ?? []) req.onText?.(part);
  return text;
};

describe('chunking and search terms', () => {
  it('chunks whole turns, keeps timestamps and caps size and span', () => {
    const entries = [line('00:00:01', 'A', 'x'.repeat(500)), line('00:00:30', 'B', 'y'.repeat(500)), line('00:10:00', 'A', 'later')];
    const chunks = chunkTranscript(entries);
    expect(chunks.map(c => [c.start, c.end])).toEqual([[1, 1], [30, 30], [600, 600]]);
    expect(chunks[0]!.text.startsWith('A: ')).toBe(true);
    expect(chunkTranscript([line('bad', 'A', 'x'), line('00:00:01', 'A', '  ')])).toEqual([]);
  });

  it('extracts search terms without stop words and builds a safe FTS query', () => {
    expect(searchTerms('What did Acme say about the pricing cap?')).toEqual(['acme', 'pricing', 'cap']);
    expect(ftsQuery(['pri"ce'], ['field sales'])).toBe('"field sales" OR "pri""ce"*');
    expect(ftsQuery([])).toBeNull();
  });

  it('infers the answer style from the question', () => {
    expect(inferMode('Give me a timeline of the Acme deal')).toBe('timeline');
    expect(inferMode('What did we decide about pricing?')).toBe('decisions');
    expect(inferMode('Prep me for my call with Jane')).toBe('prep');
    expect(inferMode('What did Jane say about budget?')).toBe('auto');
  });
});

describe('index, filters and evidence', () => {
  it('indexes transcripts, removes forgotten meetings and filters by company, person, date and topic', () => {
    seedCorpus();
    expect(syncAskIndex(db, T0)).toBe(3);
    expect(syncAskIndex(db, T0)).toBe(0);
    const all = loadMeetings(db);
    expect(all.map(m => m.recordingId)).toEqual(['101', '102', '201']);
    const ids = (f: Parameters<typeof applyFilter>[2]) => applyFilter(db, all, f).map(m => m.recordingId);
    expect(ids({ companies: ['Acme Corp'] })).toEqual(['101', '102']);
    expect(ids({ companies: ['globex'] })).toEqual(['201']);
    expect(ids({ participants: ['hank scorpio'] })).toEqual(['201']);
    expect(ids({ participants: ['teammate@studio.dev'] })).toEqual(['201']);
    expect(ids({ from: '2026-04-01', to: '2026-04-30' })).toEqual(['102']);
    expect(ids({ topics: ['mobile app'] })).toEqual(['201']);
    expect(ids({ collectionIds: ['ac-000000000000000000000001'] })).toEqual([]);
    expect(applyFilter(db, all, { collectionIds: ['c1'] }, [{ id: 'c1', filter: { companies: ['globex'] }, recordingIds: ['101'] }]).map(m => m.recordingId)).toEqual(['101', '201']);

    // Forgetting deletes the meeting's search rows at once; anything else that leaves the index is cleaned on the next pass.
    store.forget('201', T0);
    expect(syncAskIndex(db, T0)).toBe(0);
    db.prepare("UPDATE meetings SET status = 'skipped' WHERE recording_id = '102'").run();
    expect(syncAskIndex(db, T0)).toBe(1);
    expect(db.prepare("SELECT COUNT(*) AS n FROM ask_chunks WHERE recording_id = '102'").get()).toEqual({ n: 0 });
    expect(db.prepare("SELECT COUNT(*) AS n FROM ask_chunks WHERE recording_id = '201'").get()).toEqual({ n: 0 });
  });

  it('builds evidence in meeting order with timestamps and Fathom links, inside the budget', () => {
    seedCorpus();
    syncAskIndex(db, T0);
    const scope = applyFilter(db, loadMeetings(db), { companies: ['acme corp'] });
    const ev = buildEvidence(db, { question: 'How did the pricing cap change?', previousQuestion: null, mode: 'auto', scope });
    const transcript = ev.sources.filter(s => s.kind === 'transcript');
    expect(transcript.map(s => [s.recordingId, s.time])).toEqual([['101', '00:04:10'], ['102', '00:12:00']]);
    expect(transcript[0]!.url).toBe('https://fathom.video/calls/101?timestamp=250');
    expect(ev.sources.map(s => s.ref)).toEqual(ev.sources.map((_, i) => `E${i + 1}`));
    expect(ev.text).toContain('## 2026-03-02 — Acme kickoff — with Acme Corp');
    expect(ev.text.indexOf('Acme kickoff')).toBeLessThan(ev.text.indexOf('Acme pricing review'));
    expect(ev.coverage).toMatchObject({ inScope: 2, searchable: 2, used: 2, truncated: false });
    const tiny = buildEvidence(db, { question: 'pricing', previousQuestion: null, mode: 'auto', scope, budget: 300 });
    expect(tiny.coverage.truncated).toBe(true);
    expect(playbackUrl('nonsense', 5)).toBeNull();
  });

  it('validates citations: unknown refs are removed and reported', () => {
    const sources = [{ ref: 'E1' }, { ref: 'E2' }] as AskSource[];
    const out = validateCitations('Cap rose [E2, E9]. Budget [E7]. Start [E1].', sources);
    expect(out.content).toBe('Cap rose [E2]. Budget. Start [E1].');
    expect(out.cited.map(s => s.ref)).toEqual(['E1', 'E2']);
    expect(out.invalid).toEqual(['E7', 'E9']);
  });

  it('compacts history: newest turns first within the budget, without old citations', () => {
    const base = { threadId: 't', mode: 'auto' as const, filter: {}, sources: [], coverage: null, invalidRefs: [], reconciled: false, status: 'complete' as const, error: null, createdAt: T0, elapsedMs: null };
    const history = compactHistory([
      { ...base, id: '1', role: 'user', content: 'old question' },
      { ...base, id: '2', role: 'assistant', content: 'Answer [E1].' },
      { ...base, id: '3', role: 'user', content: 'new question' },
    ], 40);
    expect(history).toBe('You: Answer.\n\nUser: new question');
  });
});

describe('ask service', () => {
  const collect = () => { const events: AskStreamEvent[] = []; return { events, emit: (e: AskStreamEvent) => { events.push(e); } }; };

  it('streams a grounded answer, persists both turns and keeps only cited, valid sources', async () => {
    seedCorpus();
    const calls: InferenceRequest[] = [];
    const ask = createAskService(db, { inference: fakeInference(() => 'The cap rose from $50k [E1] to $80k [E2]. Also [E99].', calls), openAIConnected: () => true, now: () => new Date(T0) });
    const thread = ask.createThread({ filter: { companies: ['Acme Corp'] } });
    const { events, emit } = collect();
    const message = await ask.ask(thread.id, { text: 'How did the pricing cap change?' }, emit);
    expect(events[0]).toMatchObject({ type: 'start', assistantId: message.id });
    expect(events.filter(e => e.type === 'delta').map(e => (e as { text: string }).text).join('')).toContain('$80k');
    expect(events.at(-1)).toMatchObject({ type: 'done' });
    expect(message).toMatchObject({ role: 'assistant', status: 'complete', invalidRefs: ['E99'], content: 'The cap rose from $50k [E1] to $80k [E2]. Also.' });
    expect(message.sources.map(s => s.ref)).toEqual(['E1', 'E2']);
    expect(message.coverage).toMatchObject({ inScope: 2, cited: 2 });
    // Only the matching excerpts go out: the Globex meeting is outside the filter.
    expect(calls[0]!.user).not.toContain('Globex');
    expect(calls[0]!.user).toContain('pricing cap is now eighty thousand');
    expect(calls[0]!.system).not.toContain('Today is');
    expect(calls[0]!.user).toContain('Today is 30 Sept 2026');
    expect(calls[0]!.cacheKey).toMatch(/^ask-[0-9a-f]{24}$/);
    const saved = ask.thread(thread.id);
    expect(saved.title).toBe('How did the pricing cap change?');
    expect(saved.messages.map(m => m.role)).toEqual(['user', 'assistant']);

    // A short follow-up reuses the previous question's terms and sends compacted history.
    await ask.ask(thread.id, { text: 'and the budget?' }, () => undefined);
    expect(calls[1]!.user).toContain('# Conversation so far');
    expect(calls[1]!.user).not.toContain('[E99]');
  });

  it('answers without the model when nothing matches, and refuses without a ChatGPT connection', async () => {
    const calls: InferenceRequest[] = [];
    const ask = createAskService(db, { inference: fakeInference(() => 'x', calls), openAIConnected: () => false, now: () => new Date(T0) });
    const t = ask.createThread({});
    const empty = await ask.ask(t.id, { text: 'anything?' }, () => undefined);
    expect(empty.content).toMatch(/no meetings yet/i);
    seedCorpus();
    const t2 = ask.createThread({});
    const { events, emit } = collect();
    const refused = await ask.ask(t2.id, { text: 'pricing?' }, emit);
    expect(refused).toMatchObject({ status: 'error', error: 'Connect ChatGPT in Connections to ask questions.' });
    expect(events.at(-1)).toMatchObject({ type: 'error' });
    expect(calls).toHaveLength(0);
  });

  it('saves a stopped answer as cancelled with what streamed so far', async () => {
    seedCorpus();
    let release!: () => void;
    const ask = createAskService(db, {
      openAIConnected: () => true, now: () => new Date(T0),
      inference: (req) => new Promise((_, reject) => {
        req.onText?.('Partial answer [E1]');
        release = () => reject(new PlanningFailure('cancelled'));
        req.signal.addEventListener('abort', () => release());
      }),
    });
    const t = ask.createThread({});
    const pending = ask.ask(t.id, { text: 'pricing cap' }, () => undefined);
    await new Promise(r => setTimeout(r, 0));
    await expect(ask.ask(t.id, { text: 'again' }, () => undefined)).rejects.toThrow(AskError);
    ask.cancel(t.id);
    const message = await pending;
    expect(message).toMatchObject({ status: 'cancelled', content: 'Partial answer [E1]' });
  });

  it('compares with delivery records read-only when asked', async () => {
    seedCorpus();
    db.prepare("INSERT INTO projects(id, canonical_path, name, first_seen_at, last_seen_at) VALUES ('p1', '/x', 'Acme Portal', ?, ?)").run(T0, T0);
    db.prepare("UPDATE meetings SET project_id = 'p1' WHERE recording_id IN ('101','102')").run();
    db.prepare(`INSERT INTO intel_items(id, project_id, kind, norm_key, title, basis, status, evidence_state, owner, last_supported_at, created_at, updated_at)
      VALUES ('i1','p1','commitment','proposal','Send the proposal','inferred','done','verified','me',?,?,?)`).run(T0, T0, T0);
    const before = db.prepare('SELECT * FROM intel_items').all();
    const calls: InferenceRequest[] = [];
    const ask = createAskService(db, { inference: fakeInference(() => 'Promised [E1]; delivered.', calls), openAIConnected: () => true, now: () => new Date(T0) });
    const t = ask.createThread({ filter: { projectIds: ['p1'] } });
    const m = await ask.ask(t.id, { text: 'Was the proposal sent?', reconcile: true }, () => undefined);
    expect(calls[0]!.user).toContain('DAVE delivery records');
    expect(calls[0]!.user).toContain('Plan commitment "Send the proposal" — status done, evidence verified');
    expect(m.reconciled).toBe(true);
    expect(db.prepare('SELECT * FROM intel_items').all()).toEqual(before);
  });

  it('validates filters, keeps collections one level deep and saves findings from answers', async () => {
    expect(() => parseFilter({ secret: 1 })).toThrow(AskError);
    expect(() => parseFilter({ from: '03/02/2026' })).toThrow(AskError);
    expect(() => parseFilter({ recordingIds: ['abc'] })).toThrow(AskError);
    expect(parseFilter({ companies: [' Acme ', 'Acme', ''], to: '' })).toEqual({ companies: ['Acme'] });
    seedCorpus();
    const ask = createAskService(db, { inference: fakeInference(() => 'Cap is $80k [E2].'), openAIConnected: () => true, now: () => new Date(T0) });
    const acme = ask.saveCollection(null, { name: 'Acme deal', filter: { companies: ['Acme Corp'], collectionIds: ['ac-000000000000000000000001'] } });
    expect(acme).toMatchObject({ meetingCount: 2, filter: { companies: ['Acme Corp'] } });
    expect(() => ask.saveCollection(null, { name: 'Empty' })).toThrow(AskError);
    expect(ask.scope({ collectionIds: [acme.id] })).toMatchObject({ total: 2, searchable: 2, from: '2026-03-02T15:00:00.000Z' });
    expect(ask.facets().companies.map(c => c.name)).toEqual(['Acme Corp', 'globex.com']);
    const t = ask.createThread({ filter: { collectionIds: [acme.id] } });
    const answer = await ask.ask(t.id, { text: 'pricing cap?' }, () => undefined);
    const finding = ask.saveFinding(null, { title: 'Acme cap', messageId: answer.id, tags: ['pricing'] });
    expect(finding).toMatchObject({ body: 'Cap is $80k [E2].', threadId: t.id, tags: ['pricing'] });
    expect(finding.sources.map(s => s.ref)).toEqual(['E2']);
    ask.deleteThread(t.id);
    expect(ask.findings()).toHaveLength(1);
  });
});

describe('library sync', () => {
  const entries = [line('00:00:05', 'Hank Scorpio', filler(60))];
  function libraryClient(pages: { meetings: FathomMeeting[]; nextCursor: string | null }[]): FathomClient & { calls: { createdAfter: string; cursor: string | null }[] } {
    const calls: { createdAfter: string; cursor: string | null }[] = [];
    return {
      calls,
      checkKey: async () => ({ ok: true, value: true }),
      listMeetings: async () => ({ ok: true, value: { meetings: [], nextCursor: null, invalid: 0 } }),
      getTranscript: async () => ({ ok: false, error: { kind: 'not_found' } }),
      async listLibrary(query) {
        calls.push(query);
        const page = pages[query.cursor ? Number(query.cursor) : 0]!;
        return { ok: true, value: { ...page, invalid: 0 } };
      },
    };
  }

  it('backfills shared and old meetings with inline transcripts, but never queues them for promise analysis', async () => {
    const shared = meetingFixture('301', { recordedBy: 'teammate@studio.dev', createdAt: '2026-09-29T10:00:00.000Z', transcript: entries, companies: ['Globex'], summary: 'Intro call' });
    const old = meetingFixture('302', { createdAt: '2024-01-10T10:00:00.000Z', transcript: entries });
    const own = meetingFixture('303', { createdAt: '2026-09-28T10:00:00.000Z', transcript: entries });
    const waiting = meetingFixture('304', { createdAt: '2026-09-27T10:00:00.000Z', transcript: [] });
    const client = libraryClient([{ meetings: [shared, own], nextCursor: '1' }, { meetings: [old, waiting], nextCursor: null }]);
    let changed = 0;
    const library = createLibrarySync({ store, client, now: () => new Date(T0), onChanged: () => { changed++; } });
    const result = await library.sync('manual');
    expect(result).toMatchObject({ ran: true, done: true, stats: { pages: 2, listed: 4, added: 4, transcripts: 3 } });
    expect(client.calls[0]).toEqual({ createdAfter: LIBRARY_EPOCH, cursor: null });
    expect(changed).toBe(1);
    expect(store.meeting('304')?.status).toBe('waiting');
    expect(db.prepare("SELECT companies_json, fathom_summary FROM meetings WHERE recording_id = '301'").get()).toEqual({ companies_json: '["Globex"]', fathom_summary: 'Intro call' });
    const scope = { email: 'dave@studio.dev', since: new Date(Date.parse(T0) - 30 * 86_400_000).toISOString() };
    expect(store.analysisQueue(10, scope)).toEqual(['303']);
    expect(store.list({ scope }).map(m => m.recordingId)).toEqual(['303', '304']);
    expect(store.list().map(m => m.recordingId)).toHaveLength(4);
    // The next run lists incrementally from three days before the completed listing.
    await library.sync('schedule');
    expect(client.calls[2]).toEqual({ createdAfter: '2026-09-27T12:00:00.000Z', cursor: null });
  });

  it('does not run while disconnected or paused on schedule', async () => {
    const client = libraryClient([{ meetings: [], nextCursor: null }]);
    store.updateSettings({ paused: true }, T0);
    expect(await createLibrarySync({ store, client, now: () => new Date(T0) }).sync('schedule')).toEqual({ ran: false, reason: 'paused' });
    store.setConnectedAt(null, T0);
    expect(await createLibrarySync({ store, client, now: () => new Date(T0) }).sync('manual')).toEqual({ ran: false, reason: 'not_connected' });
  });

  it('lists everything accessible with transcripts inline through the fixed Fathom client', async () => {
    const urls: URL[] = [];
    const fetchFake = (async (input: string | URL | Request) => {
      urls.push(new URL(String(input)));
      return Response.json({ next_cursor: null, items: [{
        recording_id: 9, title: 'Shared call', url: 'https://fathom.video/calls/9', created_at: '2026-09-01T10:00:00Z',
        recorded_by: { email: 'boss@studio.dev' }, calendar_invitees: [],
        transcript: [{ speaker: { display_name: 'Boss' }, text: 'Hello there', timestamp: '00:00:03' }, { bad: true }],
        crm_matches: { companies: [{ name: 'Initech' }, { name: 'initech' }] },
        default_summary: { template_name: 'General', markdown_formatted: '## Summary\nHi' },
      }] });
    }) as typeof fetch;
    const client = createFathomClient({ apiKey: () => 'k', fetch: fetchFake });
    const result = await client.listLibrary!({ createdAfter: LIBRARY_EPOCH, cursor: null });
    expect(urls[0]!.searchParams.has('recorded_by[]')).toBe(false);
    expect(urls[0]!.searchParams.get('include_transcript')).toBe('true');
    expect(result).toMatchObject({ ok: true, value: { invalid: 1, meetings: [{ recordingId: '9', recordedBy: 'boss@studio.dev', companies: ['Initech'], summary: '## Summary\nHi',
      transcript: [{ speaker: 'Boss', timestamp: '00:00:03', text: 'Hello there' }] }] } });
  });
});

it('upgrades a v16 database to 17 with the Ask tables and keeps meetings', () => {
  db.prepare("INSERT INTO meetings(recording_id, title, created_at, status, first_seen_at, updated_at) VALUES ('77','Weekly',?, 'imported', ?, ?)").run(T0, T0, T0);
  // Simulate a v16 database: drop what 017 adds, then reopen.
  db.exec(`DROP TABLE ask_findings; DROP TABLE ask_collections; DROP TABLE ask_messages; DROP TABLE ask_threads; DROP TABLE ask_indexed; DROP TABLE ask_chunks;
    DROP TABLE meeting_library_state; ALTER TABLE meetings DROP COLUMN companies_json; ALTER TABLE meetings DROP COLUMN fathom_summary; UPDATE schema_meta SET version = 16;`);
  db.close();
  db = openDb(home);
  expect(db.prepare('SELECT version FROM schema_meta').get()).toEqual({ version: SCHEMA_VERSION });
  expect(db.prepare("SELECT recording_id, companies_json, fathom_summary FROM meetings").all()).toEqual([{ recording_id: '77', companies_json: '[]', fathom_summary: null }]);
  expect(fs.readdirSync(path.join(home, 'backups')).some(f => f.startsWith('v16-'))).toBe(true);
  store = meetingStore(db);
  void DatabaseSync;
});

describe('people autocomplete', () => {
  it('suggests people by name or email prefix, merges name-only sightings, ranks frequent and recent first, and skips the owner', async () => {
    const { people } = await import('../src/ask/retrieve.ts');
    seedCorpus();
    // Jane appears in a third meeting only by name (no email): merged into jane@acme.com.
    seed('103', { title: 'Acme follow-up', startedAt: '2026-09-20T15:00:00.000Z', createdAt: '2026-09-20T16:00:00.000Z',
      attendees: [{ name: 'Jane Client', email: null, domain: null, external: true, speakerName: 'Jane Client' }] }, [line('00:00:05', 'Jane Client', 'Hello')]);
    syncAskIndex(db, T0);
    const all = loadMeetings(db);
    const now = Date.parse(T0);
    expect(people(all, 'dave@studio.dev', 'ja', 8, now).map(p => [p.key, p.name, p.meetings])).toEqual([['jane@acme.com', 'Jane Client', 3]]);
    expect(people(all, 'dave@studio.dev', 'jane@ac', 8, now)[0]?.key).toBe('jane@acme.com');
    expect(people(all, 'dave@studio.dev', 'client', 8, now)[0]?.name).toBe('Jane Client');
    expect(people(all, 'dave@studio.dev', 'globex', 8, now)[0]).toMatchObject({ key: 'hank@globex.com', companies: ['globex.com'] });
    expect(people(all, 'dave@studio.dev', 'dave', 8, now)).toEqual([]);
    // The owner under another address is still the owner.
    seed('104', { title: 'Side project', startedAt: '2026-09-21T15:00:00.000Z', createdAt: '2026-09-21T16:00:00.000Z',
      attendees: [{ name: 'Dave Owner', email: 'dave@personal.dev', domain: 'personal.dev', external: true, speakerName: null }] }, [line('00:00:05', 'Dave Owner', 'Hi')]);
    expect(people(loadMeetings(db), 'dave@studio.dev', 'dav', 8, now)).toEqual([]);
    const top = people(all, 'dave@studio.dev', '', 8, now);
    expect(top[0]?.key).toBe('jane@acme.com');
    expect(top.some(p => p.key === 'teammate@studio.dev')).toBe(true);
    // Picking a suggestion scopes the chat to every meeting with that person.
    expect(applyFilter(db, all, { participants: [top[0]!.key] }).map(m => m.recordingId)).toEqual(['101', '102', '103']);
  });
});

describe('speakers count as attendees', () => {
  it('finds a person who joined without a calendar invite, by their Fathom speaker label', async () => {
    const { people } = await import('../src/ask/retrieve.ts');
    const brent = { name: 'Brent Oz', email: 'boz@triten.com', domain: 'triten.com', external: true, speakerName: null };
    const owner = { name: 'Dave Owner', email: 'dave@studio.dev', domain: 'studio.dev', external: false, speakerName: 'Dave Owner' };
    // Invited once; then joins two later calls uninvited, labelled by his email's local part.
    seed('401', { title: 'Kickoff', startedAt: '2026-06-03T15:00:00.000Z', createdAt: '2026-06-03T16:00:00.000Z', attendees: [owner, brent] }, [line('00:00:05', 'boz', 'Hello from Triten')]);
    seed('402', { title: 'Impromptu Zoom', startedAt: '2026-09-23T15:00:00.000Z', createdAt: '2026-09-23T16:00:00.000Z', attendees: [owner] }, [line('00:00:05', 'boz', 'Following up on Yardi'), line('00:01:00', "Sam's iPhone", 'hi')]);
    seed('403', { title: 'Weekly', startedAt: '2026-10-30T15:00:00.000Z', createdAt: '2026-10-30T16:00:00.000Z', attendees: [owner] }, [line('00:00:05', 'Brent Oz', 'Quick update'), line('00:00:09', 'Dave Owner', 'Thanks')]);
    syncAskIndex(db, T0);
    const all = loadMeetings(db);
    const found = people(all, 'dave@studio.dev', 'brent', 5, Date.parse(T0));
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ key: 'boz@triten.com', meetings: 3, lastAt: '2026-10-30T15:00:00.000Z', companies: ['triten.com'] });
    expect(applyFilter(db, all, { participants: ['boz@triten.com'] }).map(m => m.recordingId)).toEqual(['401', '402', '403']);
    expect(applyFilter(db, all, { companies: ['triten.com'] }).map(m => m.recordingId)).toEqual(['401', '402', '403']);
    // Devices are not people, and the owner never shows up as a suggestion.
    expect(people(all, 'dave@studio.dev', 'iphone', 5, Date.parse(T0))).toEqual([]);
    expect(people(all, 'dave@studio.dev', 'dave', 5, Date.parse(T0))).toEqual([]);
  });
});

describe('files shared in a chat', () => {
  const sow = { id: 'aaaaaaaaaaaaaaaa', name: 'Acme SOW.pdf', kind: 'pdf', pages: 2, textState: 'ready' };
  const text = 'Statement of work for Acme.\fPayment of $60k is due on sign-off of the pilot.';
  const files = (reads: string[] = []) => ({
    settled: async (id: string) => id === sow.id ? sow : null,
    read: (id: string, o: { offset?: number }) => { reads.push(id); const off = o.offset ?? 0; const end = Math.min(text.length, off + 30); return id === sow.id ? { text: text.slice(off, end), nextOffset: end < text.length ? end : null } : null; },
  });

  it('cites an attached file next to meetings, keeps it for follow-ups, and stores it on the user turn', async () => {
    seedCorpus();
    const calls: InferenceRequest[] = [];
    const ask = createAskService(db, { inference: fakeInference(req => {
      const ref = /\[(E\d+)\] p\. 2:/.exec(req.user)?.[1] ?? 'E0';
      return `The SOW says $60k [${ref}].`;
    }, calls), openAIConnected: () => true, now: () => new Date(T0), files: files() });
    const thread = ask.createThread({ filter: { companies: ['Acme Corp'] } });
    const message = await ask.ask(thread.id, { text: 'Does the SOW payment match the pricing cap?', attachments: [sow.id] }, () => undefined);
    expect(calls[0]!.user).toContain('## Shared file: Acme SOW.pdf (pdf, 2 pages');
    expect(calls[0]!.user).toContain('p. 2: Payment of $60k is due on sign-off of the pilot.');
    expect(calls[0]!.user).toContain('pricing cap is now eighty thousand');
    expect(message.sources).toEqual([expect.objectContaining({ kind: 'file', documentId: sow.id, meetingTitle: 'Acme SOW.pdf', time: 'p. 2' })]);
    expect(message.coverage?.notes[0]).toBe('Includes 1 shared file: Acme SOW.pdf.');
    const user = ask.thread(thread.id).messages[0]!;
    expect(user.sources).toEqual([expect.objectContaining({ kind: 'file', documentId: sow.id, meetingTitle: 'Acme SOW.pdf' })]);

    // The follow-up has no attachment but still sees the file.
    await ask.ask(thread.id, { text: 'When is that payment due?' }, () => undefined);
    expect(calls[1]!.user).toContain('Shared file: Acme SOW.pdf');
  });

  it('rejects bad or unknown attachments before answering', async () => {
    const ask = createAskService(db, { inference: fakeInference(() => 'x'), openAIConnected: () => true, files: files() });
    const thread = ask.createThread({});
    await expect(ask.ask(thread.id, { text: 'q', attachments: ['../etc'] }, () => undefined)).rejects.toMatchObject({ statusCode: 400 });
    await expect(ask.ask(thread.id, { text: 'q', attachments: ['bbbbbbbbbbbbbbbb'] }, () => undefined)).rejects.toMatchObject({ statusCode: 404 });
    const noFiles = createAskService(db, { inference: fakeInference(() => 'x'), openAIConnected: () => true });
    await expect(noFiles.ask(noFiles.createThread({}).id, { text: 'q', attachments: [sow.id] }, () => undefined)).rejects.toBeInstanceOf(AskError);
    expect(ask.thread(thread.id).messages).toEqual([]);
  });

  it('answers from a file alone when there are no meetings', async () => {
    const ask = createAskService(db, { inference: fakeInference(() => 'It is a SOW [E1].'), openAIConnected: () => true, files: files() });
    const m = await ask.ask(ask.createThread({}).id, { text: 'What is this?', attachments: [sow.id] }, () => undefined);
    expect(m.status).toBe('complete');
    expect(m.sources[0]).toMatchObject({ kind: 'file', time: 'p. 1' });
  });
});
