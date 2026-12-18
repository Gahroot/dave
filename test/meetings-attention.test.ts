import { describe, expect, it } from 'vitest';
import { FOLLOW_UP_DAYS, promiseState } from '../src/meetings/attention.ts';
import type { MeetingItem } from '../src/meetings/types.ts';

const NOW = new Date('2026-09-30T12:00:00.000Z');
const item = (over: Partial<MeetingItem> = {}): MeetingItem => ({
  id: 'mi-1', recordingId: '100', kind: 'commitment', text: 'Send the API docs', quote: "I'll send the API docs by Friday",
  atSeconds: 95, speaker: 'Dave Owner', speakerRole: 'me', projectId: 'p1', projectName: 'Acme', projectSource: 'model',
  duePhrase: null, dueDate: null, feature: null, status: 'open', suggestedStatus: null, statusSource: 'model', statusNote: null, statusChangedAt: null,
  edited: false, agentRunId: null, strength: "firm", strengthSource: null, deliverable: null, createdAt: NOW.toISOString(), updatedAt: NOW.toISOString(),
  meetingTitle: 'Acme weekly', meetingAt: '2026-09-28T16:00:00.000Z', meetingUrl: 'https://fathom.video/calls/100', companies: [],
  ...over,
});

describe('promise state', () => {
  it.each([
    ['due yesterday', { dueDate: '2026-09-29' }, null, 'overdue'],
    ['due today', { dueDate: '2026-09-30' }, null, 'due_soon'],
    ['due in two days', { dueDate: '2026-10-02' }, null, 'due_soon'],
    ['due in three days', { dueDate: '2026-10-03' }, null, 'open'],
    ['a week old with no work since', { meetingAt: '2026-09-23T12:00:00.000Z' }, '2026-09-20T00:00:00.000Z', 'not_followed_up'],
    ['a week old with no activity at all', { meetingAt: '2026-09-23T12:00:00.000Z' }, null, 'not_followed_up'],
    ['a week old with work since', { meetingAt: '2026-09-23T12:00:00.000Z' }, '2026-09-25T00:00:00.000Z', 'open'],
    ['six days old with no work', { meetingAt: '2026-09-24T13:00:00.000Z' }, null, 'open'],
    ['overdue beats not followed up', { meetingAt: '2026-09-01T00:00:00.000Z', dueDate: '2026-09-05' }, null, 'overdue'],
  ] as const)('%s', (_, over, lastWork, state) => {
    expect(promiseState(item(over), { lastTechnicalActivityAt: lastWork }, NOW)).toBe(state);
  });

  it('uses the documented follow-up window', () => {
    expect(FOLLOW_UP_DAYS).toBe(7);
  });
});
