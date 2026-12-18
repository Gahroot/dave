import { retainedTasks } from '../model/task-policy.ts';
import type { PortfolioProject } from '../shared/types.ts';
import type { MeetingItem } from './types.ts';

/*
 * Promise state from local facts, for a project's meeting overview. Meeting Inbox rows (candidates, rebuilds and
 * Inbox actions) are retired (docs/channels.md): meeting items stay as evidence and nothing here writes.
 */

/** A promise this old with no work on its project since the meeting is "not followed up". */
export const FOLLOW_UP_DAYS = 7;
export const DUE_SOON_DAYS = 2;
const DAY_MS = 86_400_000;

export type PromiseState = 'overdue' | 'due_soon' | 'not_followed_up' | 'open';

export type ProjectActivity = { lastTechnicalActivityAt: string | null };

/** Calendar days in UTC, so a promise due today is not overdue until tomorrow. */
function dayStart(iso: string): number {
  return Date.parse(`${iso.slice(0, 10)}T00:00:00Z`);
}

/**
 * Where an open promise stands, from local facts only: its due date, its age and
 * whether any work happened on its project since the meeting.
 */
export function promiseState(item: Pick<MeetingItem, 'dueDate' | 'meetingAt'>, activity: ProjectActivity | null, now: Date): PromiseState {
  const today = dayStart(now.toISOString());
  if (item.dueDate) {
    const due = dayStart(item.dueDate);
    if (due < today) return 'overdue';
    if (due - today <= DUE_SOON_DAYS * DAY_MS) return 'due_soon';
  }
  const meetingAt = Date.parse(item.meetingAt);
  const old = Number.isFinite(meetingAt) && now.getTime() - meetingAt >= FOLLOW_UP_DAYS * DAY_MS;
  const lastWork = activity?.lastTechnicalActivityAt ? Date.parse(activity.lastTechnicalActivityAt) : Number.NaN;
  if (old && !(Number.isFinite(lastWork) && lastWork > meetingAt)) return 'not_followed_up';
  return 'open';
}

/**
 * Last work on a project: commits, agent sessions and task updates, leaving out
 * EZ Coder's own task list like the rest of DAVE (the ezcoder-task-boundary rule).
 */
export function lastWorkAt(project: Pick<PortfolioProject, 'activity' | 'tasks'>): string | null {
  const taskTimes = retainedTasks(project.tasks).map(t => t.updatedAt).filter((v): v is string => !!v);
  return [project.activity.lastCommitAt, project.activity.lastAgentSessionAt, ...taskTimes]
    .filter((v): v is string => !!v).sort().at(-1) ?? null;
}
