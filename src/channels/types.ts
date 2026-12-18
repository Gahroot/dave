/**
 * DAVE channels: the one contract shared by the server (src/channels/*, src/server/channel-*.ts), the web UI
 * (src/ui/*) and the phone app (mobile/). Type-only plus constants: no Node imports, so both bundles can import it.
 * Design and the retired/combined/retained account: docs/channels.md.
 *
 * Invariants every side relies on:
 * - Only channels the owner deliberately creates are in the portfolio. Discovery never creates or ranks channels.
 * - The portfolio order is the owner's (pinned first, then `position`). Activity elsewhere never changes it.
 * - Every claim keeps where it came from (`refs`) and its basis; the owner's account, independent evidence,
 *   DAVE's inference and open questions are never merged.
 * - Owner corrections (`locked`) and dismissals survive re-review, re-import and new sessions.
 * - Drafts (review packages, goals, PRDs) never send, sign, accept, invoice or start work.
 * - Nothing here generates a queue the owner must clear. A quiet channel says so.
 */

// ---------- Identity ----------
/** Ids are a prefix plus 24 lowercase hex characters, e.g. "ch-0123456789abcdef01234567". */
export const ID_PREFIX = {
  channel: "ch", source: "cs", entry: "ce", fact: "cf", phase: "cp", reminder: "cr", change: "cc",
  outcome: "co", evidence: "cv", decision: "cd", brief: "cb", feedback: "cq", term: "ct", commercialEvent: "cm",
} as const;
export type IdKind = keyof typeof ID_PREFIX;
export function isId(kind: IdKind, value: unknown): value is string {
  return typeof value === "string" && new RegExp(`^${ID_PREFIX[kind]}-[0-9a-f]{24}$`).test(value);
}

// ---------- Channels ----------
export type ChannelKind = "client" | "internal";
export type ChannelState = "active" | "paused" | "archived";
export type Stage = "discovery" | "scoping" | "proposal" | "delivery" | "acceptance" | "maintenance" | "expansion" | "internal";
export const STAGES: readonly Stage[] = ["discovery", "scoping", "proposal", "delivery", "acceptance", "maintenance", "expansion", "internal"];
export type PhaseStatus = "active" | "exploratory" | "on_hold" | "closed";

export type Channel = {
  id: string;
  /** The name the owner uses in conversation. */
  name: string;
  /** Client or organisation, when there is one. Several channels may share a client without sharing history. */
  client: string | null;
  kind: ChannelKind;
  /** The owner's explanation of what belongs here, which phases matter and what to ignore. */
  purpose: string | null;
  group: string | null;
  /** Owner order inside the portfolio (0-based); pinned channels sort first. */
  position: number;
  pinned: boolean;
  state: ChannelState;
  pausedAt: string | null;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
  /** When the owner last opened the channel; "what changed since I last looked" is measured from here. */
  lastViewedAt: string | null;
};

export type Phase = { id: string; channelId: string; name: string; stage: Stage; status: PhaseStatus; position: number; createdAt: string; updatedAt: string };

// ---------- Where claims come from ----------
export type RefKind = "owner" | "document" | "meeting" | "project" | "work" | "legacy" | "inference";
export type SourceRef = {
  kind: RefKind;
  /** Document id, recording id, project id, work event id, legacy row id, entry id (owner). null for inference. */
  ref: string | null;
  /** Clause, page, timestamp, commit, version... e.g. "§2.2", "p. 3", "12:31", "v1.4 (staging)". */
  locator: string | null;
  /** Short human label, e.g. "Signed scope", "Review call, 12 Dec", "You, by voice, 14 Dec". */
  label: string;
  /** When the source event happened or was observed (ISO). */
  at: string | null;
  /** In-app hash link to open it, when one exists (e.g. "#library?rec=123"). */
  link: string | null;
};

// ---------- Sources selected for a channel ----------
export type SourceKind = "project" | "document" | "meeting" | "meeting_series" | "note";
/** How the owner says a source should be used. Comparison/historical/obsolete material never counts as current proof. */
export type SourceRole = "primary" | "comparison" | "background" | "historical" | "disputed" | "obsolete";
export const SOURCE_ROLES: readonly SourceRole[] = ["primary", "comparison", "background", "historical", "disputed", "obsolete"];
/** Selecting a source and understanding it are distinct. `missing` = referenced or suggested but not provided. */
export type CoverageState = "selected" | "reviewing" | "readable" | "partial" | "unavailable" | "missing";
export type ChannelSource = {
  id: string;
  channelId: string;
  kind: SourceKind;
  /** Project id, document id, recording id, a meeting-series pattern, or "missing:<slug>" for a missing item. */
  ref: string;
  label: string;
  role: SourceRole;
  /** The owner's words, e.g. "old importer, for comparison only". */
  roleNote: string | null;
  state: CoverageState;
  stateDetail: string | null;
  checkedAt: string | null;
  addedAt: string;
  /** Removed sources stay listed for history and never silently return as active evidence. */
  removedAt: string | null;
};
export type CoverageSummary = {
  selected: number; readable: number; reviewing: number; partial: number; unavailable: number; missing: number;
  /** Plain sentences, e.g. "Schedule B is referenced in §4 but was not provided." */
  notes: string[];
  /** Which conclusions an unavailable or partial source affects. */
  affected: { sourceId: string; conclusion: string }[];
};

// ---------- The current account (facts) ----------
export type FactKind =
  | "objective" | "home_run" | "direction" | "non_goal" | "preference" | "commitment" | "dependency" | "date"
  | "responsibility" | "risk" | "decision" | "idea" | "question" | "assumption" | "note" | "context" | "workflow" | "stakeholder";
/** Whose account it is: the owner's word, independent evidence, DAVE's inference, or an open question. */
export type Basis = "owner" | "document" | "meeting" | "code" | "inference" | "open_question";
export type Party = "me" | "client" | "third_party" | "unknown";
/** dismissed = the owner set it aside; future_phase = kept for later scoping; resolved = settled. None of these resurface. */
export type FactStatus = "current" | "superseded" | "retracted" | "dismissed" | "future_phase" | "resolved";
export type Fact = {
  id: string;
  channelId: string;
  phaseId: string | null;
  kind: FactKind;
  /** Stable normalised key; re-review and re-import update the same key instead of adding a duplicate. */
  subjectKey: string;
  text: string;
  basis: Basis;
  /** Who owns it / who acts next, when it applies. */
  party: Party | null;
  status: FactStatus;
  /** Why the status changed, in the owner's words where given (e.g. "dropped, not shipped"). */
  statusReason: string | null;
  /** Private facts never appear in client-facing drafts or voice previews. Owner notes default to private. */
  private: boolean;
  refs: SourceRef[];
  dueAt: string | null;
  /** Set by an owner correction: re-review proposes nothing over it. */
  locked: boolean;
  /** The owner update (entry) that created or last changed it, for undo. */
  entryId: string | null;
  supersedesId: string | null;
  createdAt: string;
  updatedAt: string;
};

// ---------- What the owner says (entries) ----------
export type EntryMedium = "text" | "voice" | "photo" | "paste";
/** needs_channel = waiting for the owner to pick a channel; saved = stored without interpretation (model unavailable). */
export type EntryState = "needs_channel" | "applied" | "saved" | "asked" | "undone";
export type Entry = {
  id: string;
  channelId: string | null;
  text: string;
  medium: EntryMedium;
  /** A photo or pasted document behind the entry. */
  documentId: string | null;
  state: EntryState;
  createdAt: string;
  effect: UpdateEffect | null;
};
/** The short version of what an update did. Never longer than the owner needs. */
export type UpdateEffect = {
  /** One short paragraph in plain words. */
  reply: string;
  changed: string[];
  unchanged: string[];
  conflicts: { text: string; why: string }[];
  /** At most one question, only when a genuinely ambiguous statement would change something consequential. */
  question: string | null;
  /** Change-log ids written by this update (undo targets). */
  changeIds: string[];
  /** True when DAVE's understanding is provisional (few or unread sources). */
  provisional: boolean;
  /** False when the model was unavailable and the words were saved as a note only. */
  interpreted: boolean;
};

// ---------- Change log, undo, reminders ----------
export type ChangeKind =
  | "channel" | "phase" | "source" | "fact" | "reminder" | "outcome" | "evidence" | "decision"
  | "brief" | "commercial" | "review" | "legacy_import" | "undo";
export type ChannelChange = {
  id: string;
  channelId: string;
  at: string;
  kind: ChangeKind;
  summary: string;
  entryId: string | null;
  /** Material changes are listed in "what changed since you last looked"; bookkeeping is not. */
  material: boolean;
  undoable: boolean;
  undoneAt: string | null;
};
/** remind = the owner asked to be reminded; quiet = "don't raise it again until …" (suppression). Only owner-created. */
export type Reminder = {
  id: string;
  channelId: string;
  kind: "remind" | "quiet";
  text: string;
  /** The fact this reminder or quiet rule is about, when there is one. */
  factId: string | null;
  dueAt: string | null;
  /** "until the sample comes in" */
  untilText: string | null;
  /** "unless Thursday is at risk" */
  unlessText: string | null;
  state: "active" | "acknowledged" | "done" | "cancelled";
  createdAt: string;
  acknowledgedAt: string | null;
};

// ---------- Understanding (the synthesis) ----------
/** One line of understanding. `refs` are fact, outcome, evidence or source ids behind it ("show me why"). */
export type Line = { text: string; refs: string[]; party?: Party | null; why?: string | null; consequence?: string | null };
export type AcceptanceCount = {
  phaseId: string;
  phaseName: string;
  /** Agreed outcomes in this phase (the denominator). Proposed or excluded outcomes are never counted. */
  agreed: number;
  verified: number;
  failing: number;
  unverified: number;
  /** Outcomes the client accepted (with or without exception). Verification and acceptance are separate counts. */
  accepted: number;
  deferred: number;
  /** e.g. "Schedule B is missing, so the count may be incomplete." null when complete. */
  qualifier: string | null;
  /** e.g. "Two of three agreed outcomes verified. Client sign-off pending." */
  summary: string;
};
export type PhaseView = { phase: Phase; agreed: Line[]; proposed: Line[]; acceptance: AcceptanceCount | null };
export type Understanding = {
  channelId: string;
  version: number;
  generatedAt: string;
  provisional: boolean;
  provisionalWhy: string | null;
  /** The 20-second catch-up: objective, acceptance position, most important gap, who acts next. */
  headline: string;
  objective: Line | null;
  homeRun: Line | null;
  direction: Line[];
  nonGoals: Line[];
  phases: PhaseView[];
  changedSince: { since: string | null; lines: Line[] };
  /** Decisions only the owner can make, each with why now and what waiting changes. Empty = "No action needed from you right now." */
  needsMe: Line[];
  waitingOn: Line[];
  canWait: Line[];
  risks: Line[];
  uncertainties: (Line & { wouldChange: string | null })[];
  /** Nothing needs the owner and nothing material changed. Distinct from `unchecked`. */
  quiet: boolean;
  coverage: CoverageSummary;
};

// ---------- Portfolio home ----------
export type ChannelCard = {
  channel: Channel;
  objective: string | null;
  phaseName: string | null;
  stage: Stage | null;
  /** "Where things stand", one line. */
  standing: string | null;
  /** "What needs me", one line, or null when nothing does. */
  needsMe: string | null;
  acceptance: AcceptanceCount | null;
  quiet: boolean;
  /** checked = every selected source was read; partial = some were not; unchecked = sources are selected but DAVE could
   * read none of them; no_sources = nothing selected yet (calm: the channel runs on what the owner tells DAVE). */
  check: "checked" | "partial" | "unchecked" | "no_sources";
  checkDetail: string | null;
  changedSinceViewed: boolean;
  /** Who the channel is waiting on, for the "awaiting me / awaiting client" filters. */
  awaiting: Party[];
  /** Next dated review or obligation, when known. */
  nextDate: { at: string; text: string } | null;
};
export type PortfolioHome = {
  generatedAt: string;
  /** Active and paused channels in the owner's order (pinned first). Archived ones are counted, not listed. */
  cards: ChannelCard[];
  groups: string[];
  archivedCount: number;
  /** No channels yet: help create the first one. */
  firstRun: boolean;
};

// ---------- Setup: choosing sources ----------
export type CatalogProject = { id: string; name: string; path: string; exists: boolean; lastActivityAt: string | null; channelIds: string[] };
export type CatalogMeeting = { recordingId: string; title: string; at: string; channelIds: string[] };
export type CatalogDocument = { id: string; name: string; kind: string; textState: string; createdAt: string; channelIds: string[] };
/** Discovery helps choose sources; nothing here is enrolled until the owner selects it. */
export type Catalog = { projects: CatalogProject[]; meetings: CatalogMeeting[]; documents: CatalogDocument[]; series: { key: string; label: string; count: number }[] };
export type AddSourceInput = { kind: SourceKind; ref: string; role?: SourceRole; roleNote?: string | null; label?: string | null };

// ---------- Channel detail ----------
export type ChannelDetail = {
  channel: Channel;
  phases: Phase[];
  sources: ChannelSource[];
  coverage: CoverageSummary;
  understanding: Understanding;
  /** Current facts (plus dismissed/future-phase ones with `includeAll`). */
  facts: Fact[];
  reminders: Reminder[];
  changes: ChannelChange[];
  entries: Entry[];
};

// ---------- Talking to DAVE ----------
export type TalkRequest = { text: string; medium?: EntryMedium; documentId?: string | null };
export type TalkResponse =
  | { needsChannel: true; entry: Entry; candidates: { channelId: string; name: string; why: string }[] }
  | { needsChannel: false; entry: Entry; effect: UpdateEffect; detail: ChannelDetail };
/** Questions never write ("catch me up", "why", hypotheticals). */
export type AskRequest = { question: string };
export type AskResponse = { short: string; detail: string | null; refs: SourceRef[]; uncertainties: string[]; interpreted: boolean };

// ---------- On-demand briefing across a named selection ----------
export type BriefingRequest = { channelIds?: string[]; group?: string; question?: string };
export type BriefingResponse = {
  generatedAt: string;
  question: string | null;
  /** Explains why each entry qualifies. Order follows the owner's portfolio order, never activity. */
  entries: { channelId: string; name: string; qualifies: boolean; why: string; summary: string }[];
  text: string;
  interpreted: boolean;
};

// ---------- Bringing an existing account forward ----------
export type LegacyCandidate = {
  key: string;
  kind: "direction_note" | "confirmed_item" | "outcome" | "meeting_commitment" | "decision" | "dismissal";
  text: string;
  projectName: string | null;
  at: string | null;
  /** What it would become in the channel, e.g. "Private note", "Agreed outcome (from your finish line)". */
  becomes: string;
};
export type LegacyPreview = { channelId: string; candidates: LegacyCandidate[]; note: string };
export type HistoryHit = { kind: "note" | "item" | "meeting" | "document" | "decision"; id: string; text: string; projectName: string | null; at: string | null; link: string | null };

// ---------- Acceptance and evidence ----------
export type OutcomeBasis = "agreed" | "proposed" | "inferred" | "disputed" | "replaced" | "excluded" | "owner_account" | "internal";
/** Only these count towards the agreed denominator. */
export const COUNTED_BASES: readonly OutcomeBasis[] = ["agreed", "owner_account", "internal"];
export type Verification = "verified" | "failing" | "partial" | "unverified";
export type Outcome = {
  id: string;
  channelId: string;
  phaseId: string | null;
  /** Clause or reference label, e.g. "§2.2". */
  label: string | null;
  /** What the client should be able to do. */
  promise: string;
  basis: OutcomeBasis;
  refs: SourceRef[];
  demonstration: string | null;
  /** True when DAVE suggested the demonstration (never presented as a client requirement). */
  demonstrationSuggested: boolean;
  dependencies: { text: string; party: Party }[];
  reviewer: string | null;
  reviewWindow: string | null;
  position: number;
  status: "current" | "superseded" | "removed";
  locked: boolean;
  createdAt: string;
  updatedAt: string;
  /** Derived on read from evidence: current failure beats older passes; wrong-version evidence never verifies. */
  verification: Verification;
  verificationWhy: string;
  /** Latest client decision on this outcome, if any. */
  decision: Decision | null;
};
export type EvidenceKind = "test" | "demo" | "sample" | "receipt" | "signoff" | "code" | "document" | "meeting" | "owner_report";
export type EvidenceResult = "pass" | "fail" | "partial" | "missing" | "info";
export type Evidence = {
  id: string;
  channelId: string;
  outcomeId: string | null;
  kind: EvidenceKind;
  summary: string;
  result: EvidenceResult;
  observedAt: string;
  version: string | null;
  environment: string | null;
  /** Whether it was observed on the agreed version/environment/sample. false = cannot prove the outcome. null = unknown. */
  appliesToAgreed: boolean | null;
  mismatchWhy: string | null;
  refs: SourceRef[];
  createdAt: string;
  supersededAt: string | null;
};
export type DecisionKind = "accepted" | "accepted_with_exception" | "rejected" | "deferred" | "waived" | "scope_change_approved";
export type Decision = {
  id: string;
  channelId: string;
  outcomeId: string | null;
  phaseId: string | null;
  kind: DecisionKind;
  /** Who decided, as named in the record or by the owner. */
  by: string | null;
  at: string;
  conditions: string | null;
  /** documented = a record exists; owner_account = the owner says so. Never merged. */
  basis: "documented" | "owner_account";
  refs: SourceRef[];
  createdAt: string;
  undoneAt: string | null;
};
export type AcceptanceView = {
  channelId: string;
  phase: Phase | null;
  /** Counted outcomes, in order. */
  outcomes: Outcome[];
  /** Proposed, inferred, disputed, replaced or excluded outcomes: visible, never counted. */
  outside: Outcome[];
  count: AcceptanceCount;
  exceptions: Line[];
  /** The next steps to sign-off under the agreed process. */
  path: Line[];
};
export type ReviewPackage = {
  channelId: string;
  phaseId: string | null;
  variant: "private" | "client";
  title: string;
  markdown: string;
  /** What the client draft left out and why (private facts, commercials, other clients, unverified claims). */
  withheld: string[];
  generatedAt: string;
};

// ---------- Feedback to goals and PRDs ----------
export type FeedbackClass = "missing_agreed" | "defect" | "different_experience" | "new_workflow" | "unclear" | "already_passed" | "duplicate" | "cancelled";
export type FeedbackItem = {
  id: string;
  channelId: string;
  text: string;
  refs: SourceRef[];
  classification: FeedbackClass;
  /** Comments describing the same underlying problem share a group. */
  groupKey: string;
  outcomeId: string | null;
  briefLineageId: string | null;
  status: "current" | "cancelled" | "superseded";
  createdAt: string;
};
export type BriefStatus = "draft" | "kept" | "delegated" | "future_phase" | "declined" | "superseded";
export type Brief = {
  id: string;
  /** Every version of the same brief shares a lineage id. */
  lineageId: string;
  version: number;
  channelId: string;
  phaseId: string | null;
  title: string;
  /** A short goal that stands alone. */
  goal: string;
  /** A self-contained PRD in Markdown. Never contains private notes, commercials, other clients or verbatim client quotes. */
  prd: string;
  status: BriefStatus;
  /** What changed against the previous version; when work is underway, only the new or changed requirements. */
  changeNote: string | null;
  outcomeIds: string[];
  feedbackIds: string[];
  ownerEdited: boolean;
  createdAt: string;
  updatedAt: string;
};
export type ConsolidateRequest = { text?: string; recordingIds?: string[]; documentIds?: string[]; phaseId?: string | null };
export type ConsolidateResponse = { items: FeedbackItem[]; briefs: Brief[]; summary: string; interpreted: boolean };

// ---------- Commercials (private) ----------
export type TermKind = "fee" | "installment" | "maintenance" | "warranty" | "support" | "hosting" | "payment_terms" | "review_window" | "other";
export type TriggerEvent = "proposal_accepted" | "contract_signed" | "delivery" | "launch" | "testing_complete" | "phase_approved" | "fixed_date" | "days_after_delivery" | "unknown";
export type Term = {
  id: string;
  channelId: string;
  phaseId: string | null;
  kind: TermKind;
  text: string;
  /** Integer cents; never floats. */
  amountCents: number | null;
  currency: string | null;
  trigger: TriggerEvent | null;
  offsetDays: number | null;
  dayBasis: "calendar" | "business" | null;
  fixedDate: string | null;
  basis: "documented" | "owner_account";
  refs: SourceRef[];
  createdAt: string;
  updatedAt: string;
};
export type CommercialEventKind = "proposal_accepted" | "contract_signed" | "delivered" | "launched" | "testing_complete" | "phase_approved" | "invoiced" | "paid";
export type CommercialEvent = {
  id: string;
  channelId: string;
  phaseId: string | null;
  termId: string | null;
  kind: CommercialEventKind;
  amountCents: number | null;
  currency: string | null;
  at: string | null;
  basis: "documented" | "owner_account";
  refs: SourceRef[];
  note: string | null;
  createdAt: string;
};
/** A missing payment record never establishes nonpayment: absent evidence reads as "unknown". */
export type TermState = "expected" | "eligible" | "invoiced" | "due" | "overdue" | "paid" | "unknown";
export type CommercialView = {
  channelId: string;
  terms: Term[];
  events: CommercialEvent[];
  lines: { termId: string; state: TermState; startsAt: string | null; explanation: string; missing: string[] }[];
  summary: string;
};

/**
 * Routes (all loopback + CSRF/origin guard, JSON bodies ≤ 64 KB). Owner: src/server/channel-routes.ts unless marked [work]
 * (src/server/channel-work-routes.ts). Errors: {error: string} with 400 / 404 / 409 / 503 (model unavailable).
 *
 *  GET   /api/channels[?archived=1]                  -> PortfolioHome (archived=1: only archived cards, for restore)
 *  POST  /api/channels            {name, client?, kind?, purpose?, group?} -> ChannelDetail
 *  POST  /api/channels/order      {ids: string[]}    -> PortfolioHome          (owner order; pinned still first)
 *  GET   /api/channels/catalog?q=                    -> Catalog
 *  POST  /api/channels/briefing   BriefingRequest    -> BriefingResponse       (read-only; never reorders)
 *  POST  /api/talk                TalkRequest & {channelId?} -> TalkResponse   (no channelId and no unambiguous name => needsChannel)
 *  POST  /api/talk/:entryId/assign {channelId}       -> TalkResponse
 *  GET   /api/history/search?q=                      -> {hits: HistoryHit[]}  (read-only; never reactivates anything)
 *  GET   /api/channels/:id[?all=1]                   -> ChannelDetail
 *  PATCH /api/channels/:id        {name?, client?, kind?, purpose?, group?, pinned?, state?} -> ChannelDetail
 *  GET   /api/channels/:id/pause-preview             -> {obligations: Line[], reminders: Reminder[]}
 *  POST  /api/channels/:id/viewed {}                 -> {ok: true}
 *  POST  /api/channels/:id/sources {items: AddSourceInput[]} -> ChannelDetail
 *  PATCH /api/channels/:id/sources/:sourceId {role?, roleNote?, label?, retry?} -> ChannelDetail
 *  GET   /api/channels/:id/sources/:sourceId/impact  -> {claims: Line[]}       (what removing it would change)
 *  POST  /api/channels/:id/sources/:sourceId/remove {} -> ChannelDetail
 *  POST  /api/channels/:id/sources/:sourceId/move {channelId} -> ChannelDetail (moves association; never copies private facts)
 *  POST  /api/channels/:id/review {}                 -> ChannelDetail          (reads selected sources; idempotent)
 *  POST  /api/channels/:id/talk   TalkRequest        -> TalkResponse
 *  POST  /api/channels/:id/ask    AskRequest         -> AskResponse            (never writes)
 *  PATCH /api/channels/:id/facts/:factId {text?, status?, statusReason?, party?, private?, dueAt?} -> ChannelDetail (locks the fact)
 *  POST  /api/channels/:id/changes/:changeId/undo {} -> ChannelDetail
 *  POST  /api/channels/:id/phases {name, stage, status?} -> ChannelDetail
 *  PATCH /api/channels/:id/phases/:phaseId {name?, stage?, status?, position?} -> ChannelDetail
 *  POST  /api/channels/:id/reminders {kind, text, factId?, dueAt?, untilText?, unlessText?} -> ChannelDetail
 *  PATCH /api/channels/:id/reminders/:reminderId {state} -> ChannelDetail
 *  GET   /api/channels/:id/legacy                    -> LegacyPreview
 *  POST  /api/channels/:id/legacy/import {keys: string[]} -> ChannelDetail
 * [work]
 *  GET   /api/channels/:id/acceptance                -> {phases: AcceptanceView[]}
 *  POST  /api/channels/:id/acceptance/extract {documentIds?: string[], phaseId?} -> {phases: AcceptanceView[], notes: string[]}
 *  POST  /api/channels/:id/outcomes {phaseId?, label?, promise, basis, demonstration?, dependencies?, reviewer?, reviewWindow?} -> {phases: AcceptanceView[]}
 *  PATCH /api/channels/:id/outcomes/:outcomeId {...same fields, status?} -> {phases: AcceptanceView[]}
 *  POST  /api/channels/:id/evidence {outcomeId?, kind, summary, result, observedAt?, version?, environment?, appliesToAgreed?, mismatchWhy?} -> {phases: AcceptanceView[]}
 *  POST  /api/channels/:id/evidence/:evidenceId/supersede {} -> {phases: AcceptanceView[]}
 *  POST  /api/channels/:id/decisions {outcomeId?, phaseId?, kind, by?, at?, conditions?, basis} -> {phases: AcceptanceView[]}
 *  POST  /api/channels/:id/decisions/:decisionId/undo {} -> {phases: AcceptanceView[]}
 *  POST  /api/channels/:id/review-package {phaseId?, variant} -> ReviewPackage   (a draft: never sends, signs or closes anything)
 *  POST  /api/channels/:id/feedback/consolidate ConsolidateRequest -> ConsolidateResponse
 *  GET   /api/channels/:id/feedback                  -> {items: FeedbackItem[]}  (private breakdown)
 *  GET   /api/channels/:id/briefs[?all=1]            -> {briefs: Brief[]}       (latest version per lineage; all=1 includes superseded)
 *  POST  /api/channels/:id/briefs {title?, instruction, phaseId?} -> Brief    (draft a brief from the current understanding)
 *  PATCH /api/channels/:id/briefs/:briefId {status?, title?, goal?, prd?} -> Brief (owner edit => ownerEdited)
 *  POST  /api/channels/:id/briefs/:briefId/revise {instruction} -> Brief       (new version in the same lineage, with changeNote)
 *  GET   /api/channels/:id/commercials               -> CommercialView
 *  POST  /api/channels/:id/commercials/terms  Partial<Term> & {kind, text, basis} -> CommercialView
 *  PATCH /api/channels/:id/commercials/terms/:termId Partial<Term> -> CommercialView
 *  POST  /api/channels/:id/commercials/events Partial<CommercialEvent> & {kind, basis} -> CommercialView
 *  POST  /api/channels/:id/commercials/extract {documentIds?: string[]} -> CommercialView
 */
