import {
  Ban, Bot, CalendarClock, CircleCheck, CircleDashed, CircleDot, CircleHelp, CirclePlay, CircleSlash, CircleStop, CircleX,
  Clock, ClockAlert, CloudOff, Eye, Flag, Gavel, Hand, Handshake, KeyRound, Lightbulb, ListChecks, LoaderCircle,
  MessageCircleQuestion, MessageSquareWarning, PackageCheck, Plug, Send, TriangleAlert, Unplug, UserCheck, type LucideIcon,
  Code, FilePlus, FlaskConical, GraduationCap, Repeat, Rocket, Search, ShieldCheck, Stamp, UserRound, Wrench,
  CalendarPlus, Archive, Pause, Presentation, Route, Sparkles, Target,
} from "lucide-react";
import type { RunStatus } from "../agents/types.ts";
import type { InboxKind } from "../shared/types.ts";
import type { NextStepKind } from "../model/delivery-next-step.ts";
import type { ItemKind, ItemStatus, MeetingStatus, PromiseStateName } from "../meetings/types.ts";
import type { PromiseGroup } from "./meetings-model.ts";
import type { BriefStatus, CoverageState, DecisionKind, EvidenceResult, TermState, Verification } from "../channels/types.ts";
import type { Basis, DeliveryStep, EvidenceState, Freshness as IntelFreshness, Lane, MoveKind, ObjectiveCategory, ProposalKind, ReadinessLevel, SourceHealth, TaskState } from "../intel/types.ts";

/**
 * The one status language. Tone answers "whose move is it", the icon shape answers
 * "what kind", the label says exactly what. Color is never the only signal.
 *
 * amber  = your move          blue  = working, no decision     green = done or passed
 * red    = broken             gray  = parked, not run, cached  violet = DAVE's guess
 */
export const TONES = ["amber", "blue", "green", "red", "gray", "violet"] as const;
export type Tone = (typeof TONES)[number];
export type StatusSpec = Readonly<{ tone: Tone; icon: LucideIcon; label: string; spin?: boolean }>;

/** Tones that ask for the owner or flag a failure get a row rail; calm states do not. */
export const RAIL_TONES: ReadonlySet<Tone> = new Set(["amber", "red", "violet"]);
export const hasRail = (tone: Tone): boolean => RAIL_TONES.has(tone);

/** Agent runs. Labels stay identical to the words the walkthroughs and help text use. */
export const RUN_STATUS: Readonly<Record<RunStatus, StatusSpec>> = {
  queued: { tone: "gray", icon: Clock, label: "Queued" },
  starting: { tone: "blue", icon: LoaderCircle, label: "Preparing workspace", spin: true },
  running: { tone: "blue", icon: LoaderCircle, label: "Working", spin: true },
  waiting: { tone: "amber", icon: Hand, label: "Needs permission" },
  review: { tone: "amber", icon: Eye, label: "Review or reply" },
  checking: { tone: "blue", icon: LoaderCircle, label: "Running checks", spin: true },
  accepted: { tone: "green", icon: UserCheck, label: "Accepted, not merged" },
  failed: { tone: "red", icon: CircleX, label: "Failed" },
  stopped: { tone: "gray", icon: CircleStop, label: "Stopped" },
  interrupted: { tone: "amber", icon: TriangleAlert, label: "Disconnected" },
};

export type MilestoneStatus = "ready" | "waiting" | "handed-off" | "needs-review" | "accepted" | "contested";
export const MILESTONE_STATUS: Readonly<Record<MilestoneStatus, StatusSpec>> = {
  ready: { tone: "blue", icon: CirclePlay, label: "Ready" },
  waiting: { tone: "gray", icon: Clock, label: "Waiting" },
  "handed-off": { tone: "blue", icon: Send, label: "Sent off" },
  "needs-review": { tone: "amber", icon: Eye, label: "Needs your review" },
  accepted: { tone: "green", icon: UserCheck, label: "Accepted by you" },
  contested: { tone: "amber", icon: Gavel, label: "Sent back, decide" },
};

/** The delivery "what now" step, as shown on Inbox rows and the delivery header. */
export const NEXT_STEP: Readonly<Record<NextStepKind, StatusSpec>> = {
  setup: { tone: "amber", icon: Flag, label: "Set the goal" },
  scope: { tone: "amber", icon: ListChecks, label: "Define finished" },
  plan: { tone: "amber", icon: ListChecks, label: "Plan the pieces" },
  send: { tone: "amber", icon: Send, label: "Ready to send" },
  waiting: { tone: "blue", icon: Clock, label: "With your coding tool" },
  stalled: { tone: "amber", icon: ClockAlert, label: "Gone quiet" },
  review: { tone: "amber", icon: Eye, label: "Needs your review" },
  unblock: { tone: "amber", icon: Hand, label: "Blocked on someone" },
  decide: { tone: "amber", icon: Gavel, label: "Your decision" },
  done: { tone: "green", icon: PackageCheck, label: "Ready for a person" },
};

export type CheckResult = "passed" | "failed" | "interrupted" | "not-run";
export const CHECK_RESULT: Readonly<Record<CheckResult, StatusSpec>> = {
  passed: { tone: "green", icon: CircleCheck, label: "Passed" },
  failed: { tone: "red", icon: CircleX, label: "Failed" },
  interrupted: { tone: "amber", icon: TriangleAlert, label: "Interrupted" },
  "not-run": { tone: "gray", icon: CircleDashed, label: "Not run" },
};
export const checkResult = (exitCode: number | null | undefined, ran = true): CheckResult =>
  !ran ? "not-run" : exitCode === 0 ? "passed" : exitCode === null || exitCode === undefined ? "interrupted" : "failed";

/** Reported criteria come from the agent: never green, because nobody independent checked them. */
export type CriterionResult = "met" | "failed" | "unknown";
export const CRITERION_REPORTED: Readonly<Record<CriterionResult, StatusSpec>> = {
  met: { tone: "gray", icon: Bot, label: "Reported met" },
  failed: { tone: "red", icon: CircleX, label: "Reported failed" },
  unknown: { tone: "gray", icon: CircleHelp, label: "Unknown" },
};

/** Data freshness. Cached is never drawn like checked. */
export type Freshness = "checked" | "cached" | "unavailable";
export const FRESHNESS: Readonly<Record<Freshness, StatusSpec>> = {
  checked: { tone: "green", icon: CircleCheck, label: "Checked" },
  cached: { tone: "gray", icon: CircleDashed, label: "Cached" },
  unavailable: { tone: "red", icon: CloudOff, label: "Unavailable" },
};

export const INBOX_KIND: Readonly<Record<InboxKind, StatusSpec>> = {
  "approval-request": { tone: "amber", icon: Eye, label: "Approval" },
  "failed-run": { tone: "red", icon: CircleX, label: "Failed run" },
  "agent-question": { tone: "amber", icon: MessageCircleQuestion, label: "Question" },
  "ready-for-review": { tone: "amber", icon: Eye, label: "Ready for review" },
  "conflicting-work": { tone: "red", icon: TriangleAlert, label: "Conflicting work" },
  inspection: { tone: "violet", icon: Lightbulb, label: "Suggestion" },
  "meeting-promise": { tone: "amber", icon: Handshake, label: "Your promise" },
  "client-idea": { tone: "violet", icon: Lightbulb, label: "Client idea" },
};

export type InboxCategory = "decision" | "ready" | "waiting";
export const INBOX_CATEGORY: Readonly<Record<InboxCategory, StatusSpec>> = {
  decision: { tone: "amber", icon: MessageCircleQuestion, label: "Needs decision" },
  ready: { tone: "blue", icon: CirclePlay, label: "Ready to work" },
  waiting: { tone: "gray", icon: Clock, label: "Waiting" },
};

export const PROMISE_GROUP: Readonly<Record<PromiseGroup, StatusSpec>> = {
  overdue: { tone: "red", icon: ClockAlert, label: "Overdue" },
  due_soon: { tone: "amber", icon: CalendarClock, label: "Due soon" },
  open: { tone: "blue", icon: CircleDot, label: "Open" },
  looks_done: { tone: "violet", icon: CircleHelp, label: "Looks done?" },
};

export const PROMISE_STATE: Readonly<Record<PromiseStateName, StatusSpec>> = {
  overdue: { tone: "red", icon: ClockAlert, label: "Overdue" },
  due_soon: { tone: "amber", icon: CalendarClock, label: "Due soon" },
  not_followed_up: { tone: "amber", icon: Eye, label: "No work since the call" },
  open: { tone: "blue", icon: CircleDot, label: "Open" },
};

export const ITEM_STATUS: Readonly<Record<ItemStatus, StatusSpec>> = {
  open: { tone: "blue", icon: CircleDot, label: "Open" },
  planned: { tone: "blue", icon: ListChecks, label: "Planned" },
  looks_done: { tone: "violet", icon: CircleHelp, label: "Looks done?" },
  done: { tone: "green", icon: CircleCheck, label: "Done" },
  dropped: { tone: "gray", icon: CircleSlash, label: "Dropped" },
};

export const ITEM_KIND: Readonly<Record<ItemKind, StatusSpec>> = {
  commitment: { tone: "amber", icon: Handshake, label: "Promise" },
  suggestion: { tone: "violet", icon: Lightbulb, label: "Suggestion" },
  pain_point: { tone: "red", icon: MessageSquareWarning, label: "Pain point" },
  decision: { tone: "blue", icon: Gavel, label: "Decision" },
};

export const MEETING_STATUS: Readonly<Record<MeetingStatus, StatusSpec>> = {
  waiting: { tone: "gray", icon: Clock, label: "Waiting" },
  unavailable: { tone: "gray", icon: CloudOff, label: "Unavailable" },
  skipped: { tone: "gray", icon: CircleSlash, label: "Skipped" },
  imported: { tone: "blue", icon: CircleDashed, label: "Imported, not analyzed" },
  analyzed: { tone: "green", icon: CircleCheck, label: "Analyzed" },
  failed: { tone: "red", icon: CircleX, label: "Failed" },
  forgotten: { tone: "gray", icon: Ban, label: "Forgotten" },
};

export type ConnectionState = "connected" | "disconnected" | "pending" | "error" | "invalid-key" | "paused";
export const CONNECTION: Readonly<Record<ConnectionState, StatusSpec>> = {
  connected: { tone: "green", icon: Plug, label: "Connected" },
  disconnected: { tone: "gray", icon: Unplug, label: "Not connected" },
  pending: { tone: "blue", icon: LoaderCircle, label: "Connecting", spin: true },
  error: { tone: "red", icon: CircleX, label: "Unavailable" },
  "invalid-key": { tone: "red", icon: KeyRound, label: "Key rejected" },
  paused: { tone: "gray", icon: Clock, label: "Paused" },
};

/** Delivery Intelligence. Evidence states stay apart: observed code is never drawn like verified. */
export const EVIDENCE_STATE: Readonly<Record<EvidenceState, StatusSpec>> = {
  not_implemented: { tone: "gray", icon: CircleDashed, label: "Not implemented" },
  implementation_observed: { tone: "blue", icon: Code, label: "Implementation observed" },
  unverified: { tone: "violet", icon: CircleHelp, label: "Unverified" },
  verified: { tone: "green", icon: ShieldCheck, label: "Verified" },
  blocked: { tone: "red", icon: Ban, label: "Blocked" },
  unknown: { tone: "gray", icon: CircleHelp, label: "Unknown" },
};

/** Reached means evidenced at that level only; the four levels are never merged into "done". */
export const READINESS_LEVEL: Readonly<Record<ReadinessLevel, StatusSpec>> = {
  code_complete: { tone: "blue", icon: Code, label: "Code complete" },
  deployed: { tone: "blue", icon: Rocket, label: "Deployed" },
  usable_by_client: { tone: "blue", icon: UserRound, label: "Usable by client" },
  client_accepted: { tone: "green", icon: UserCheck, label: "Client accepted" },
};

export const BASIS: Readonly<Record<Basis, StatusSpec>> = {
  confirmed: { tone: "green", icon: UserCheck, label: "Confirmed" },
  inferred: { tone: "violet", icon: Lightbulb, label: "Inferred by DAVE" },
};

export const PROPOSAL_KIND: Readonly<Record<ProposalKind, StatusSpec>> = {
  outcome_draft: { tone: "amber", icon: FilePlus, label: "Draft outcome" },
  new_requirement: { tone: "amber", icon: ListChecks, label: "New requirement" },
  scope_change: { tone: "amber", icon: Gavel, label: "Scope change" },
  deadline_change: { tone: "amber", icon: CalendarClock, label: "Deadline change" },
  new_commitment: { tone: "amber", icon: Handshake, label: "New commitment" },
  mark_complete: { tone: "violet", icon: CircleHelp, label: "Looks complete?" },
  mark_obsolete: { tone: "violet", icon: CircleSlash, label: "Looks obsolete?" },
  conflict: { tone: "red", icon: TriangleAlert, label: "Conflict" },
  clarification: { tone: "amber", icon: MessageCircleQuestion, label: "Clarification" },
};

export const OBJECTIVE_CATEGORY: Readonly<Record<ObjectiveCategory, StatusSpec>> = {
  coding: { tone: "blue", icon: Code, label: "Coding" },
  investigation: { tone: "blue", icon: Search, label: "Investigation" },
  client_action: { tone: "amber", icon: UserRound, label: "Client action" },
  access_configuration: { tone: "amber", icon: KeyRound, label: "Access or configuration" },
  testing: { tone: "blue", icon: FlaskConical, label: "Testing" },
  deployment: { tone: "blue", icon: Rocket, label: "Deployment" },
  training: { tone: "blue", icon: GraduationCap, label: "Training" },
  approval: { tone: "amber", icon: Stamp, label: "Approval" },
};

/** Age of project knowledge. Never is drawn like unavailable, not like fresh. */
export const DELIVERY_FRESHNESS: Readonly<Record<IntelFreshness, StatusSpec>> = {
  fresh: { tone: "green", icon: CircleCheck, label: "Fresh" },
  aging: { tone: "gray", icon: Repeat, label: "Aging" },
  stale: { tone: "amber", icon: ClockAlert, label: "Stale" },
  never: { tone: "gray", icon: CircleDashed, label: "Never checked" },
};

export const SOURCE_HEALTH: Readonly<Record<SourceHealth["state"], StatusSpec>> = {
  ok: { tone: "green", icon: CircleCheck, label: "Synced" },
  degraded: { tone: "amber", icon: Wrench, label: "Degraded" },
  unavailable: { tone: "red", icon: CloudOff, label: "Unavailable" },
  not_connected: { tone: "gray", icon: Unplug, label: "Not connected" },
};

/** The four delivery steps. Only the last one is green: sign-off is the client's word, not ours. */
export const DELIVERY_STEP: Readonly<Record<DeliveryStep, StatusSpec>> = {
  production_ready: { tone: "blue", icon: ShieldCheck, label: "Production-ready" },
  live: { tone: "blue", icon: Rocket, label: "Live" },
  using: { tone: "blue", icon: UserRound, label: "Client using it" },
  signed_off: { tone: "green", icon: UserCheck, label: "Signed off" },
};

/** Moves are always yours (amber), except chasing someone else, which flags a client blocker (red). */
export const MOVE_KIND: Readonly<Record<MoveKind, StatusSpec>> = {
  confirm_finish_line: { tone: "amber", icon: Target, label: "Confirm the finish line" },
  decide: { tone: "amber", icon: Gavel, label: "Decide" },
  chase: { tone: "red", icon: Hand, label: "Chase" },
  verify: { tone: "amber", icon: Eye, label: "Check it" },
  rethink: { tone: "amber", icon: Route, label: "Rethink" },
  step: { tone: "amber", icon: Flag, label: "Next step" },
  demo: { tone: "amber", icon: Presentation, label: "Show the client" },
  target_date: { tone: "amber", icon: CalendarPlus, label: "Set a target date" },
};

/** Suggested tasks. Sent is "working, no decision"; paused waits on one of your moves. */
export const TASK_STATE: Readonly<Record<TaskState, StatusSpec>> = {
  ready: { tone: "gray", icon: CircleDashed, label: "Ready to send" },
  sent: { tone: "blue", icon: Send, label: "Sent to EZcoder" },
  waiting: { tone: "amber", icon: Pause, label: "Paused" },
};

/** Where a piece of work belongs. DAVE's guess is drawn separately (violet) by the caller. */
export const LANE: Readonly<Record<Lane, StatusSpec>> = {
  finish_line: { tone: "blue", icon: Target, label: "Finish line" },
  extra: { tone: "gray", icon: Sparkles, label: "Extra" },
  phase2: { tone: "gray", icon: Archive, label: "Phase 2" },
};

// ---------- Channels ----------
/** Whether DAVE could check a portfolio row. Quiet is a separate, calm state: "could not check" is never drawn as quiet. */
export type CardCheck = "checked" | "partial" | "unchecked" | "no_sources";
export const CARD_CHECK: Readonly<Record<CardCheck, StatusSpec>> = {
  checked: { tone: "green", icon: CircleCheck, label: "Checked" },
  partial: { tone: "amber", icon: TriangleAlert, label: "Partly checked" },
  unchecked: { tone: "red", icon: CloudOff, label: "Could not check" },
  no_sources: { tone: "gray", icon: CircleDashed, label: "No sources yet" },
};
/** Selecting a source and reading it are distinct. */
export const COVERAGE_STATE: Readonly<Record<CoverageState, StatusSpec>> = {
  selected: { tone: "gray", icon: CircleDashed, label: "Selected" },
  reviewing: { tone: "blue", icon: LoaderCircle, label: "Reviewing", spin: true },
  readable: { tone: "green", icon: CircleCheck, label: "Read" },
  partial: { tone: "amber", icon: TriangleAlert, label: "Partly read" },
  unavailable: { tone: "red", icon: CircleX, label: "Could not read" },
  missing: { tone: "amber", icon: CircleHelp, label: "Missing" },
};
/** Derived from evidence. Only "verified" is green; a current failure is red. */
export const VERIFICATION: Readonly<Record<Verification, StatusSpec>> = {
  verified: { tone: "green", icon: CircleCheck, label: "Verified" },
  failing: { tone: "red", icon: CircleX, label: "Failing" },
  partial: { tone: "amber", icon: CircleDot, label: "Partly shown" },
  unverified: { tone: "gray", icon: CircleDashed, label: "Not shown yet" },
};
export const EVIDENCE_RESULT: Readonly<Record<EvidenceResult, StatusSpec>> = {
  pass: { tone: "green", icon: CircleCheck, label: "Pass" },
  fail: { tone: "red", icon: CircleX, label: "Fail" },
  partial: { tone: "amber", icon: CircleDot, label: "Partial" },
  missing: { tone: "gray", icon: CircleHelp, label: "Missing" },
  info: { tone: "gray", icon: Eye, label: "For information" },
};
/** Client decisions are a separate count from verification. */
export const DECISION_KIND: Readonly<Record<DecisionKind, StatusSpec>> = {
  accepted: { tone: "green", icon: UserCheck, label: "Accepted" },
  accepted_with_exception: { tone: "amber", icon: UserCheck, label: "Accepted with an exception" },
  rejected: { tone: "red", icon: CircleX, label: "Rejected" },
  deferred: { tone: "gray", icon: Clock, label: "Deferred" },
  waived: { tone: "gray", icon: CircleSlash, label: "Waived" },
  scope_change_approved: { tone: "blue", icon: Stamp, label: "Scope change approved" },
};
/** A draft is DAVE's (violet); nothing here sends or starts work. */
export const BRIEF_STATUS: Readonly<Record<BriefStatus, StatusSpec>> = {
  draft: { tone: "violet", icon: Sparkles, label: "Draft" },
  kept: { tone: "green", icon: CircleCheck, label: "Kept" },
  delegated: { tone: "blue", icon: Send, label: "Delegated" },
  future_phase: { tone: "gray", icon: Archive, label: "Future phase" },
  declined: { tone: "gray", icon: Ban, label: "Declined" },
  superseded: { tone: "gray", icon: Clock, label: "Older version" },
};
/** A missing payment record is "unknown", never overdue. */
export const TERM_STATE: Readonly<Record<TermState, StatusSpec>> = {
  expected: { tone: "gray", icon: Clock, label: "Expected" },
  eligible: { tone: "amber", icon: Flag, label: "Can be invoiced" },
  invoiced: { tone: "blue", icon: Send, label: "Invoiced" },
  due: { tone: "amber", icon: CalendarClock, label: "Due" },
  overdue: { tone: "red", icon: ClockAlert, label: "Overdue" },
  paid: { tone: "green", icon: CircleCheck, label: "Paid" },
  unknown: { tone: "gray", icon: CircleHelp, label: "Unknown" },
};
