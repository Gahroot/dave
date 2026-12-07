/**
 * Pure logic for the retired Agent desk's read-only history screens. Mirrors the web's
 * AgentPlatform / AgentRunWorkspace rules.
 * No React Native imports: tested from the root suite.
 */
import { ACTIVE, ATTENTION, type AgentRun, type AgentSettings, type CheckCommand, type RunEvent } from "../../../../src/agents/types.ts";
import type { RunFilter } from "../../../../src/ui/navigation.ts";

export type { RunFilter };

export const FILTERS: readonly (readonly [RunFilter, string])[] = [["all", "All"], ["attention", "Needs attention"], ["active", "Active"], ["queued", "Queued"], ["finished", "Finished"]];

export function inFilter(run: AgentRun, filter: RunFilter): boolean {
  return filter === "all" || filter === "attention" && ATTENTION.includes(run.status) || filter === "active" && ACTIVE.includes(run.status)
    || filter === "queued" && run.status === "queued" || filter === "finished" && (run.status === "accepted" || run.status === "stopped");
}

export function countRuns(runs: readonly AgentRun[], filter: RunFilter): number {
  return runs.filter((run) => inFilter(run, filter)).length;
}

export type ExecutionState = "enabled" | "paused" | "disabled";
export function executionState(settings: AgentSettings): ExecutionState {
  return settings.enabled ? settings.paused ? "paused" : "enabled" : "disabled";
}

/** Same reason line as the web desk row. */
export function runReason(run: AgentRun): string {
  return run.reason || (run.status === "queued" ? "Waiting for capacity, accepted dependencies, and a project slot." : "");
}

// ── Route params (src/ui/navigation.ts rules) ──────────────────────────────

const first = (value: string | string[] | undefined): string | null => (Array.isArray(value) ? value[0] : value) ?? null;
export function runId(value: string | string[] | undefined): string | null {
  const one = first(value);
  return one && /^[a-f0-9-]{36}$/.test(one) ? one : null;
}
export function identifier(value: string | string[] | undefined): string | null {
  const one = first(value);
  return one && /^[a-zA-Z0-9_-]{1,200}$/.test(one) ? one : null;
}
export function meetingItemId(value: string | string[] | undefined): string | null {
  const one = first(value);
  return one && /^mi-[0-9a-f]{24}$/.test(one) ? one : null;
}
export function runFilter(value: string | string[] | undefined): RunFilter {
  const one = first(value);
  return FILTERS.some(([f]) => f === one) ? one as RunFilter : "all";
}

// ── Run workspace ──────────────────────────────────────────────────────────

/** Append new events after the cursor, keeping the latest 500 like the web. */
export function appendEvents(old: readonly RunEvent[], next: readonly RunEvent[]): { events: RunEvent[]; cursor: number | null } {
  const last = next[next.length - 1];
  if (!last) return { events: [...old], cursor: null };
  return { events: [...old, ...next].slice(-500), cursor: last.seq };
}

export function activityText(events: readonly RunEvent[]): string {
  return events.map((event) => event.kind === "output" ? event.text : `\n[${event.kind}] ${event.text}\n`).join("") || "No activity yet.";
}

export function passingCount(run: AgentRun): number {
  return run.packet?.checks.filter((check) => check.exitCode === 0).length ?? 0;
}

export function pendingChecks(run: AgentRun): CheckCommand[] {
  const done = run.packet?.checks ?? [];
  return run.checks.filter((configured) => !done.some((d) => d.label === configured.label));
}

/** Web gate: evidence, a message, every criterion confirmed, and all checks passing (or manual acknowledgement when none). */

/** Actions after which the web clears the message draft. */

export type ReviewMark = "not-run" | "passed" | "failed";
export function reviewMark(run: AgentRun): ReviewMark {
  if (!run.packet) return "not-run";
  if (run.checks.length && passingCount(run) === run.checks.length) return "passed";
  return run.packet.checks.some((check) => check.exitCode !== 0) ? "failed" : "not-run";
}

export type LadderKey = { reported: "done" | "working" | "unfinished"; checks: "none" | "failed" | "passed" | "not-run"; accepted: boolean; reviewing: boolean };
export function ladderState(run: AgentRun): LadderKey {
  const configured = run.checks.length;
  const results = run.packet?.checks ?? [];
  const reported = !!run.packet || ["review", "checking", "accepted"].includes(run.status);
  return {
    reported: reported ? "done" : ACTIVE.includes(run.status) || run.status === "queued" ? "working" : "unfinished",
    checks: !configured ? "none" : results.some((c) => c.exitCode !== 0) ? "failed" : results.length === configured ? "passed" : "not-run",
    accepted: run.status === "accepted",
    reviewing: run.status === "review",
  };
}
