import type {
  AcceptanceCount, BriefStatus, Brief, ChannelCard, ChannelDetail, ChannelSource, CommercialEventKind, CoverageState, DecisionKind, EvidenceKind,
  EvidenceResult, Fact, FactKind, FeedbackClass, FeedbackItem, Line, OutcomeBasis, Party, Reminder, SourceKind, SourceRef, SourceRole, Stage,
  TermKind, TermState, TriggerEvent, Verification, Basis,
} from "../channels/types.ts";
import type { HomeFilters } from "./navigation.ts";

/** Pure view-model helpers for the channel portfolio and channel pages. No React, no fetch. */

// ---------- Labels ----------
export const STAGE_LABELS: Readonly<Record<Stage, string>> = {
  discovery: "Discovery", scoping: "Scoping", proposal: "Proposal review", delivery: "Delivery", acceptance: "Acceptance",
  maintenance: "Maintenance", expansion: "Expansion", internal: "Internal",
};
export const ROLE_LABELS: Readonly<Record<SourceRole, string>> = {
  primary: "Primary", comparison: "Comparison only", background: "Background", historical: "Historical", disputed: "Disputed", obsolete: "Obsolete",
};
export const SOURCE_KIND_LABELS: Readonly<Record<SourceKind, string>> = {
  project: "Code project", document: "Document", meeting: "Meeting", meeting_series: "Meeting series", note: "Note",
};
export const COVERAGE_LABELS: Readonly<Record<CoverageState, string>> = {
  selected: "Selected, not read yet", reviewing: "Reviewing", readable: "Read", partial: "Partly read", unavailable: "Could not read", missing: "Missing",
};
export const FACT_KIND_LABELS: Readonly<Record<FactKind, string>> = {
  objective: "Objective", home_run: "Home run", direction: "Direction", non_goal: "Not doing", preference: "Standing preference",
  commitment: "Commitment", dependency: "Dependency", date: "Date", responsibility: "Who owns it", risk: "Risk", decision: "Decision",
  idea: "Idea", question: "Open question", assumption: "Assumption", note: "Note", context: "Context", workflow: "Workflow", stakeholder: "Stakeholder",
};
export const BASIS_LABELS: Readonly<Record<Basis, string>> = {
  owner: "Your account", document: "From a document", meeting: "From a meeting", code: "From the code", inference: "DAVE's inference", open_question: "Open question",
};
export const PARTY_LABELS: Readonly<Record<Party, string>> = { me: "You", client: "Client", third_party: "Someone else", unknown: "Unknown" };
export const VERIFICATION_LABELS: Readonly<Record<Verification, string>> = { verified: "Verified", failing: "Failing", partial: "Partly shown", unverified: "Not shown yet" };
export const OUTCOME_BASIS_LABELS: Readonly<Record<OutcomeBasis, string>> = {
  agreed: "Agreed", proposed: "Proposed only", inferred: "DAVE's inference", disputed: "Disputed", replaced: "Replaced", excluded: "Excluded",
  owner_account: "Your account", internal: "Internal goal",
};
export const DECISION_LABELS: Readonly<Record<DecisionKind, string>> = {
  accepted: "Accepted", accepted_with_exception: "Accepted with an exception", rejected: "Rejected", deferred: "Deferred", waived: "Waived",
  scope_change_approved: "Scope change approved",
};
export const EVIDENCE_KIND_LABELS: Readonly<Record<EvidenceKind, string>> = {
  test: "Test", demo: "Demo", sample: "Sample", receipt: "Receipt", signoff: "Sign-off", code: "Code", document: "Document", meeting: "Meeting", owner_report: "Your report",
};
export const EVIDENCE_RESULT_LABELS: Readonly<Record<EvidenceResult, string>> = { pass: "Pass", fail: "Fail", partial: "Partial", missing: "Missing", info: "For information" };
export const BRIEF_STATUS_LABELS: Readonly<Record<BriefStatus, string>> = {
  draft: "Draft", kept: "Kept", delegated: "Delegated", future_phase: "Future phase", declined: "Declined", superseded: "Older version",
};
/** Statuses the owner can choose for a brief (superseded is set by revising). */
export const BRIEF_CHOICES: readonly BriefStatus[] = ["draft", "kept", "delegated", "future_phase", "declined"];
export const FEEDBACK_CLASS_LABELS: Readonly<Record<FeedbackClass, string>> = {
  missing_agreed: "Missing agreed capability", defect: "Defect", different_experience: "Wants a different experience", new_workflow: "New workflow",
  unclear: "Unclear", already_passed: "Already passed", duplicate: "Duplicate", cancelled: "Cancelled",
};
export const TERM_KIND_LABELS: Readonly<Record<TermKind, string>> = {
  fee: "Fee", installment: "Instalment", maintenance: "Maintenance", warranty: "Warranty", support: "Support", hosting: "Hosting",
  payment_terms: "Payment terms", review_window: "Review window", other: "Other",
};
export const TRIGGER_LABELS: Readonly<Record<TriggerEvent, string>> = {
  proposal_accepted: "Proposal accepted", contract_signed: "Contract signed", delivery: "Delivery", launch: "Launch", testing_complete: "Testing complete",
  phase_approved: "Phase approved", fixed_date: "Fixed date", days_after_delivery: "Days after delivery", unknown: "Unknown",
};
export const COMMERCIAL_EVENT_LABELS: Readonly<Record<CommercialEventKind, string>> = {
  proposal_accepted: "Proposal accepted", contract_signed: "Contract signed", delivered: "Delivered", launched: "Launched",
  testing_complete: "Testing complete", phase_approved: "Phase approved", invoiced: "Invoiced", paid: "Paid",
};
export const TERM_STATE_LABELS: Readonly<Record<TermState, string>> = {
  expected: "Expected", eligible: "Can be invoiced", invoiced: "Invoiced", due: "Due", overdue: "Overdue", paid: "Paid", unknown: "Unknown",
};

export const options = <T extends string>(labels: Readonly<Record<T, string>>, keys?: readonly T[]) =>
  (keys ?? Object.keys(labels) as T[]).map(value => ({ value, label: labels[value] }));

// ---------- Portfolio home ----------
/** How a row reads at a glance. `unchecked`/`partial` (DAVE could not check) never look like `quiet`. */
export type RowState = "unchecked" | "partial" | "needs" | "quiet" | "normal" | "paused";
export function rowState(card: ChannelCard): RowState {
  if (card.check === "unchecked") return "unchecked";
  if (card.channel.state === "paused") return "paused";
  if (card.check === "partial") return "partial";
  if (card.needsMe) return "needs";
  if (card.quiet) return "quiet";
  return "normal";
}
/** Rows the eye can move past. A row DAVE could not fully check never recedes. */
export const recedes = (card: ChannelCard): boolean => (card.check === "checked" || card.check === "no_sources") && (card.quiet || card.channel.state === "paused") && !card.needsMe;

export function checkLine(card: ChannelCard): string | null {
  if (card.check === "checked") return null;
  // "Where things stand" already says no sources are selected; a second line would only repeat it.
  if (card.check === "no_sources") return null;
  const lead = card.check === "unchecked" ? "DAVE could not check this channel" : "Some sources could not be read";
  return card.checkDetail ? `${lead}: ${card.checkDetail}` : `${lead}.`;
}

/** The "What needs me" cell: the line itself, or a calm sentence that is clearly not "could not check". */
export function needsLine(card: ChannelCard): string {
  if (card.needsMe) return card.needsMe;
  if (card.check === "unchecked") return "Unknown until DAVE can check it.";
  if (card.channel.state === "paused") return "Paused.";
  return "Nothing right now.";
}

export function acceptanceLine(count: AcceptanceCount | null): string | null {
  if (!count || count.agreed === 0) return count?.summary || null;
  const parts = [`${count.verified} of ${count.agreed} verified`];
  if (count.failing) parts.push(`${count.failing} failing`);
  if (count.accepted) parts.push(`${count.accepted} accepted by the client`);
  return `${count.phaseName}: ${parts.join(", ")}`;
}

export function stageLine(card: ChannelCard): string | null {
  const parts = [card.phaseName, card.stage ? STAGE_LABELS[card.stage] : null].filter((p): p is string => !!p);
  const unique = parts.filter((p, i) => parts.findIndex(q => q.toLowerCase() === p.toLowerCase()) === i);
  return unique.length ? unique.join(" · ") : null;
}

export const UPCOMING_DAYS = 14;
export function isUpcoming(at: string | null | undefined, now: Date, days = UPCOMING_DAYS): boolean {
  if (!at) return false;
  const t = Date.parse(at);
  if (!Number.isFinite(t)) return false;
  const start = new Date(now); start.setHours(0, 0, 0, 0);
  return t >= start.getTime() && t <= now.getTime() + days * 86_400_000;
}

/** Client-side filters; the order is never changed. */
export function filterCards(cards: readonly ChannelCard[], filters: HomeFilters, now: Date): ChannelCard[] {
  return cards.filter(card => {
    if (filters.archived !== (card.channel.state === "archived")) return false;
    if (filters.group && (card.channel.group ?? "") !== filters.group) return false;
    if (filters.stage && card.stage !== filters.stage) return false;
    if (filters.needsMe && !card.needsMe && !card.awaiting.includes("me")) return false;
    if (filters.upcoming && !isUpcoming(card.nextDate?.at, now)) return false;
    if (filters.waitingOnClient && !card.awaiting.includes("client")) return false;
    return true;
  });
}
export const filtersActive = (f: HomeFilters): boolean => !!(f.group || f.stage || f.needsMe || f.upcoming || f.waitingOnClient);

/** The owner's order: pinned first, then position. Stable; never looks at activity. */
export function ownerOrder<T extends { channel: { pinned: boolean; position: number } }>(cards: readonly T[]): T[] {
  return cards.map((c, i) => ({ c, i })).sort((a, b) => Number(b.c.channel.pinned) - Number(a.c.channel.pinned) || a.c.channel.position - b.c.channel.position || a.i - b.i).map(x => x.c);
}

/**
 * Moves one channel up or down in the owner's order. Pinned channels stay above unpinned ones, so a move never
 * crosses that boundary. Returns the full id list to POST, or null when the move is not possible.
 */
export function moveInOrder(cards: readonly ChannelCard[], id: string, delta: -1 | 1): string[] | null {
  const ordered = ownerOrder(cards);
  const index = ordered.findIndex(c => c.channel.id === id);
  const target = index + delta;
  const self = ordered[index], other = ordered[target];
  if (index < 0 || !self || !other || self.channel.pinned !== other.channel.pinned) return null;
  const ids = ordered.map(c => c.channel.id);
  ids[index] = other.channel.id; ids[target] = self.channel.id;
  return ids;
}

/** Applies an order locally (optimistic), keeping pinned first. */
export function applyOrder(cards: readonly ChannelCard[], ids: readonly string[]): ChannelCard[] {
  const pos = new Map(ids.map((id, i) => [id, i]));
  return ownerOrder(cards.map(c => pos.has(c.channel.id) ? { ...c, channel: { ...c.channel, position: pos.get(c.channel.id)! } } : c));
}

/** Groups in first-seen portfolio order, then any extra named groups. */
export function groupsOf(cards: readonly ChannelCard[], extra: readonly string[] = []): string[] {
  const seen = new Set<string>();
  for (const g of [...ownerOrder(cards).map(c => c.channel.group), ...extra]) if (g) seen.add(g);
  return [...seen];
}

/** Sidebar entries: active and paused channels in the owner's order. */
export function sidebarChannels(cards: readonly ChannelCard[]): { id: string; name: string; pinned: boolean; paused: boolean }[] {
  return ownerOrder(cards.filter(c => c.channel.state !== "archived")).map(c => ({ id: c.channel.id, name: c.channel.name, pinned: c.channel.pinned, paused: c.channel.state === "paused" }));
}

// ---------- Pause ----------
/** Reminders the owner keeps when pausing: every active one unless they untick it. */
export const defaultKeptReminders = (reminders: readonly Reminder[]): string[] => reminders.filter(r => r.state === "active").map(r => r.id);
/** Reminders to cancel after pausing: active ones the owner did not keep. */
export const remindersToCancel = (reminders: readonly Reminder[], kept: readonly string[]): string[] =>
  reminders.filter(r => r.state === "active" && !kept.includes(r.id)).map(r => r.id);

// ---------- Sources and coverage ----------
export const activeSources = (sources: readonly ChannelSource[]): ChannelSource[] => sources.filter(s => !s.removedAt);
export const removedSources = (sources: readonly ChannelSource[]): ChannelSource[] => sources.filter(s => !!s.removedAt);
export const COVERAGE_ORDER: readonly CoverageState[] = ["selected", "readable", "reviewing", "partial", "unavailable", "missing"];
export function coverageCounts(sources: readonly ChannelSource[]): Record<CoverageState, number> {
  const counts = { selected: 0, readable: 0, reviewing: 0, partial: 0, unavailable: 0, missing: 0 } as Record<CoverageState, number>;
  for (const s of activeSources(sources)) counts[s.state]++;
  return counts;
}
export const canRetry = (source: ChannelSource): boolean => source.state === "unavailable" || source.state === "partial" || source.state === "missing";

/** Where an in-app link to a source goes, when there is one. */
export function sourceLink(source: Pick<ChannelSource, "kind" | "ref">): string | null {
  if (source.kind === "meeting" && /^\d{1,20}$/.test(source.ref)) return `#library?section=meetings&rec=${source.ref}`;
  if (source.kind === "document" && /^[A-Za-z0-9_-]{1,120}$/.test(source.ref)) return `/api/files/${source.ref}/content`;
  return null;
}

/** A catalog pick waiting to be added, with the owner's role and note. */
export type Pick_ = { kind: SourceKind; ref: string; label: string; role: SourceRole; roleNote: string };
export const pickKey = (p: { kind: SourceKind; ref: string }) => `${p.kind}:${p.ref}`;
export function togglePick(picks: readonly Pick_[], item: Omit<Pick_, "role" | "roleNote">): Pick_[] {
  const key = pickKey(item);
  return picks.some(p => pickKey(p) === key) ? picks.filter(p => pickKey(p) !== key) : [...picks, { ...item, role: "primary", roleNote: "" }];
}
export const picksToInput = (picks: readonly Pick_[]) => picks.map(p => ({ kind: p.kind, ref: p.ref, label: p.label, role: p.role, roleNote: p.roleNote.trim() || null }));

// ---------- "Why": resolving a line's refs ----------
export type WhyItem = { key: string; label: string; detail: string | null; link: string | null };
const refItem = (r: SourceRef, key: string): WhyItem => ({ key, label: r.label, detail: [r.locator, r.at ? r.at.slice(0, 10) : null].filter(Boolean).join(" · ") || null, link: r.link });

/**
 * A line's refs are fact, outcome, evidence or source ids. Facts expand to where they came from; sources to the
 * source; anything else (outcomes, evidence) points at the Acceptance view.
 */
export function whyFor(line: Pick<Line, "refs">, detail: Pick<ChannelDetail, "facts" | "sources" | "channel">): WhyItem[] {
  const out: WhyItem[] = [];
  const seen = new Set<string>();
  const push = (item: WhyItem) => { if (!seen.has(item.key)) { seen.add(item.key); out.push(item); } };
  for (const id of line.refs) {
    const fact = detail.facts.find(f => f.id === id);
    if (fact) {
      if (!fact.refs.length) push({ key: fact.id, label: BASIS_LABELS[fact.basis], detail: fact.text, link: null });
      fact.refs.forEach((r, i) => push(refItem(r, `${fact.id}:${i}`)));
      continue;
    }
    const source = detail.sources.find(s => s.id === id);
    if (source) { push({ key: source.id, label: source.label, detail: `${SOURCE_KIND_LABELS[source.kind]} · ${COVERAGE_LABELS[source.state]}`, link: sourceLink(source) }); continue; }
    if (id.startsWith("co-") || id.startsWith("cv-") || id.startsWith("cd-")) { push({ key: id, label: id.startsWith("cv-") ? "Acceptance evidence" : "Acceptance outcome", detail: null, link: `#channel/${detail.channel.id}?view=acceptance` }); continue; }
    push({ key: id, label: "A record in this channel", detail: null, link: null });
  }
  return out;
}

// ---------- Client intelligence ----------
export type FactSection = { id: string; title: string; facts: Fact[]; empty: string };
const visible = (f: Fact) => f.status === "current" || f.status === "future_phase";
export function clientSections(facts: readonly Fact[]): FactSection[] {
  const of = (...kinds: FactKind[]) => facts.filter(f => kinds.includes(f.kind) && f.status === "current");
  return [
    { id: "objective", title: "What they hired us to accomplish", facts: of("objective"), empty: "No objective recorded yet. Tell DAVE in your own words." },
    { id: "home_run", title: "What would make this a home run", facts: of("home_run"), empty: "Nobody has described the ideal result yet." },
    { id: "workflows", title: "How they actually work", facts: of("workflow", "context"), empty: "No workflows recorded." },
    { id: "stakeholders", title: "Who is involved and who decides", facts: of("stakeholder", "responsibility"), empty: "No stakeholders recorded." },
    { id: "decisions", title: "Decisions and why", facts: of("decision"), empty: "No decisions recorded." },
    { id: "ideas", title: "Ideas and future phase", facts: facts.filter(f => visible(f) && (f.kind === "idea" || f.status === "future_phase")), empty: "No ideas parked for later." },
  ];
}

// ---------- Work: briefs and feedback ----------
/** Latest version per lineage first, with older versions (when loaded) behind it. */
export function lineages(briefs: readonly Brief[]): { latest: Brief; older: Brief[] }[] {
  const by = new Map<string, Brief[]>();
  for (const b of briefs) by.set(b.lineageId, [...(by.get(b.lineageId) ?? []), b]);
  return [...by.values()].map(list => {
    const sorted = [...list].sort((a, b) => b.version - a.version);
    return { latest: sorted[0]!, older: sorted.slice(1) };
  }).sort((a, b) => b.latest.updatedAt.localeCompare(a.latest.updatedAt));
}
export const briefText = (b: Pick<Brief, "title" | "goal" | "prd">): string => `# ${b.title}\n\n## Goal\n\n${b.goal.trim()}\n\n${b.prd.trim()}\n`;

export function feedbackGroups(items: readonly FeedbackItem[]): { key: string; classification: FeedbackClass; items: FeedbackItem[] }[] {
  const by = new Map<string, FeedbackItem[]>();
  for (const item of items) by.set(item.groupKey, [...(by.get(item.groupKey) ?? []), item]);
  return [...by.entries()].map(([key, list]) => ({ key, classification: list[0]!.classification, items: list }));
}

// ---------- Commercials ----------
/** Integer cents to a display amount; never floats in storage. */
export function formatCents(cents: number | null, currency: string | null): string {
  if (cents === null || !Number.isFinite(cents)) return "Amount not recorded";
  const code = currency && /^[A-Z]{3}$/.test(currency) ? currency : null;
  const value = cents / 100;
  try { return code ? new Intl.NumberFormat(undefined, { style: "currency", currency: code }).format(value) : value.toFixed(2); }
  catch { return `${value.toFixed(2)}${code ? ` ${code}` : ""}`; }
}
/** "1,250.50" or "1250" to integer cents; null when blank or not a number. */
export function parseCents(text: string): number | null {
  const clean = text.replace(/[,\s]/g, "").replace(/^[^\d-]+/, "");
  if (!clean) return null;
  if (!/^-?\d+(\.\d{1,2})?$/.test(clean)) return null;
  const [whole = "0", frac = ""] = clean.replace("-", "").split(".");
  const cents = Number(whole) * 100 + Number(frac.padEnd(2, "0"));
  return clean.startsWith("-") ? -cents : cents;
}

// ---------- Changes ----------
/** Undo targets of one update, in the order written, with their summaries when known. */
export function effectChanges(changeIds: readonly string[], changes: ChannelDetail["changes"]): { id: string; summary: string; undoable: boolean; undone: boolean }[] {
  return changeIds.map(id => {
    const change = changes.find(c => c.id === id);
    return { id, summary: change?.summary ?? "A change from this update", undoable: change ? change.undoable : true, undone: !!change?.undoneAt };
  });
}

/** Short relative day for dates in rows ("Today", "Tomorrow", "Fri 19 Dec"). */
export function shortDate(iso: string | null | undefined, now = new Date()): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return "";
  const day = (x: Date) => Math.floor(new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime() / 86_400_000);
  const diff = day(d) - day(now);
  if (diff === 0) return "Today";
  if (diff === 1) return "Tomorrow";
  if (diff === -1) return "Yesterday";
  return d.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" });
}
