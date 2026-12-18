import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb, type Db } from '../src/db/index.ts';
import type { DatedCommit } from '../src/adapters/git.ts';
import { memoryKeyStore } from '../src/meetings/credentials.ts';
import { DISCLOSURE_VERSION } from '../src/meetings/disclosure.ts';
import { gatherEvidence } from '../src/meetings/followup.ts';
import { createMeetingService, type MeetingService } from '../src/meetings/service.ts';
import { PlanningFailure, type InferenceRequest } from '../src/providers/openai.ts';
import type { PortfolioProject } from '../src/shared/types.ts';
import { meetingFixture } from './meeting-fixtures.ts';
import { project as projectFixture, task } from './helpers.ts';

const NOW = new Date('2026-09-30T12:00:00.000Z');
const MEETING_AT = '2026-09-20T16:00:00.000Z';
const PROJECT: PortfolioProject = projectFixture({ id: 'p1', name: 'Acme', canonicalPath: '/work/acme', tasks: [
  task({ id: 'ez1', title: 'Publish API docs', status: 'done', source: 'ezboss-plan', updatedAt: '2026-09-25T10:00:00.000Z' }),
  task({ id: 'ec1', title: 'EZ Coder internal task', status: 'done', source: 'ezcoder-tasks', updatedAt: '2026-09-25T10:00:00.000Z' }),
  task({ id: 'ez2', title: 'Old done task', status: 'done', source: 'ezboss-plan', updatedAt: '2026-09-01T10:00:00.000Z' }),
] });
const COMMITS: DatedCommit[] = [
  { at: '2026-09-27T09:00:00.000Z', subject: 'docs: publish API reference for Acme' },
  { at: '2026-09-10T09:00:00.000Z', subject: 'old commit before the meeting' },
];

let home: string;
let db: Db;
let services: MeetingService[];
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'dave-meeting-followup-'));
  db = openDb(home);
  db.exec("INSERT INTO projects VALUES('p1','/work/acme','Acme','2026-01-01','2026-01-01')");
  services = [];
});
afterEach(async () => {
  for (const s of services) await s.close();
  db.close();
  fs.rmSync(home, { recursive: true, force: true });
});

const EMPTY_ANALYSIS = JSON.stringify({ summary: { headline: 'h', overview: 'o', direction: [] }, my_commitments: [], client_suggestions: [], client_pain_points: [], decisions: [], status_updates: [] });

function setup(options: { connected?: boolean; answer?: (req: InferenceRequest) => string; commits?: DatedCommit[] } = {}) {
  const calls: InferenceRequest[] = [];
  const gitCalls: string[] = [];
  const commits = options.commits ?? [...COMMITS];
  const service = createMeetingService(db, {
    keyStore: memoryKeyStore(),
    now: () => NOW,
    openAIConnected: () => options.connected ?? true,
    portfolioProjects: () => [PROJECT],
    commits: async p => { gitCalls.push(p); return commits; },
    inference: async req => {
      calls.push(req);
      if (req.cacheKey === 'dave-meetings-v1') return EMPTY_ANALYSIS;
      return options.answer?.(req) ?? JSON.stringify({ done: [{ promise: 'C1', evidence: ['E1'] }] });
    },
  });
  services.push(service);
  service.store.upsertMeeting(meetingFixture('100', { startedAt: MEETING_AT, createdAt: MEETING_AT }), NOW.toISOString());
  db.prepare(`INSERT INTO meeting_items(id, recording_id, kind, text, quote, at_seconds, speaker, speaker_role, project_id, status, created_at, updated_at)
    VALUES ('mi-0123456789abcdef01234567', '100', 'commitment', 'Send the API docs', 'I''ll send the API docs', 20, 'Dave', 'me', 'p1', 'open', ?, ?)`)
    .run(NOW.toISOString(), NOW.toISOString());
  return { service, calls, gitCalls, commits, item: () => service.store.item('mi-0123456789abcdef01234567') };
}

describe('the "Looks done?" follow-up check is retired', () => {
  it('never asks the model about promises and never marks one "Looks done?", even with consent and a connection', async () => {
    const { service, calls, item } = setup();
    service.store.setAutoExtract(true, DISCLOSURE_VERSION, NOW.toISOString());
    expect('runFollowup' in service).toBe(false);
    // The scheduler's tick is sync + automatic analysis only; it used to chain the follow-up check after them.
    vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval', 'clearTimeout', 'clearInterval'] });
    try {
      service.startScheduler();
      await vi.advanceTimersByTimeAsync(7 * 3_600_000);
    } finally { vi.useRealTimers(); }
    await new Promise(r => setTimeout(r, 20));
    expect(calls.filter(c => c.cacheKey !== 'dave-meetings-v1')).toEqual([]);
    expect(item()).toMatchObject({ status: 'open', suggestedStatus: null });
  });
});

describe('local work evidence', () => {
  it('collects only accepted agent runs finished after the meeting', async () => {
    const run = db.prepare(`INSERT INTO agent_runs(id, project_id, request_key, request_json, title, prompt, criteria_json, checks_json, status, branch, next_prompt, created_at, updated_at)
      VALUES (?, 'p1', ?, '{}', ?, 'p', '[]', '[]', ?, ?, '', ?, ?)`);
    run.run('r1', 'k1', 'Add background export', 'accepted', 'b1', '2026-09-21T00:00:00.000Z', '2026-09-26T08:00:00.000Z');
    run.run('r2', 'k2', 'Rejected attempt', 'failed', 'b2', '2026-09-21T00:00:00.000Z', '2026-09-26T09:00:00.000Z');
    run.run('r3', 'k3', 'Accepted before the call', 'accepted', 'b3', '2026-09-01T00:00:00.000Z', '2026-09-02T09:00:00.000Z');
    const evidence = await gatherEvidence({ db, commits: async () => [] }, PROJECT, MEETING_AT);
    expect(evidence.map(e => [e.kind, e.id, e.title])).toEqual([
      ['run', 'run:r1', 'Add background export'],
      ['task', expect.stringMatching(/^task:[0-9a-f]{16}$/), 'Publish API docs'],
    ]);
  });
});

describe('project meetings overview', () => {
  it('shows the project items, the latest call direction and local work since that call', async () => {
    const { service, calls, gitCalls } = setup();
    service.store.setMeetingProject('100', 'p1', 'user', NOW.toISOString());
    db.prepare(`INSERT INTO meeting_extractions(id, recording_id, instructions_hash, transcript_hash, provider, model, summary_json, created_at)
      VALUES ('e1', '100', 'h', 't', 'openai', 'gpt-6-astra', ?, ?)`).run(JSON.stringify({ headline: 'Docs and export', overview: 'o', direction: ['Ship docs first'] }), NOW.toISOString());
    const overview = await service.projectOverview('p1');
    expect(overview.items.map(i => i.text)).toEqual(['Send the API docs']);
    // Ten days old, but the EZBoss task finished after the call counts as work since.
    expect(overview.promiseStates).toEqual({ 'mi-0123456789abcdef01234567': 'open' });
    expect(overview.lastCall).toEqual({ recordingId: '100', title: 'Meeting 100', at: MEETING_AT, headline: 'Docs and export', direction: ['Ship docs first'] });
    expect(overview.sinceLastCall.map(e => [e.kind, e.title])).toEqual([['commit', 'docs: publish API reference for Acme'], ['task', 'Publish API docs']]);
    // Reading the overview never calls the model.
    expect(calls).toHaveLength(0);
    expect(gitCalls).toEqual(['/work/acme']);
    await expect(service.projectOverview('unknown')).rejects.toThrow('Unknown project');
  });
});
