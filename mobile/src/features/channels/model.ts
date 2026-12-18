/**
 * Pure view-model helpers for the phone's channel portfolio and channel screen.
 * No React Native imports, so they typecheck (and can be tested) from the repo root.
 * Every shape comes from the shared contract (../../../../src/channels/types.ts);
 * labels follow the contract's own words (e.g. "No action needed from you right now.").
 */
import {
  isId,
  type AcceptanceCount, type BriefStatus, type ChannelCard, type ChannelChange, type ChannelDetail, type ChannelState,
  type DecisionKind, type Line, type Party, type PhaseStatus, type PortfolioHome, type Stage, type UpdateEffect, type Verification,
} from "../../../../src/channels/types.ts";
import type { Tone } from "../../../../src/ui/status.ts";

// ── Labels ─────────────────────────────────────────────────────────────────

/** The contract's words for an empty "needs me". */
export const NO_ACTION = "No action needed from you right now.";

export const STAGE_LABEL: Readonly<Record<Stage, string>> = {
  discovery: "Discovery", scoping: "Scoping", proposal: "Proposal", delivery: "Delivery",
  acceptance: "Acceptance", maintenance: "Maintenance", expansion: "Expansion", internal: "Internal",
};
export const PHASE_STATUS_LABEL: Readonly<Record<PhaseStatus, string>> = {
  active: "Active", exploratory: "Exploratory", on_hold: "On hold", closed: "Closed",
};
export const STATE_LABEL: Readonly<Record<ChannelState, string>> = { active: "Active", paused: "Paused", archived: "Archived" };
export const CHECK_LABEL: Readonly<Record<ChannelCard["check"], string>> = {
  checked: "Checked", partial: "Partly checked", unchecked: "Could not check", no_sources: "No sources yet",
};
export const VERIFICATION_LABEL: Readonly<Record<Verification, string>> = {
  verified: "Verified", failing: "Failing", partial: "Partly verified", unverified: "Not verified yet",
};
export const DECISION_LABEL: Readonly<Record<DecisionKind, string>> = {
  accepted: "Client accepted", accepted_with_exception: "Accepted with exception", rejected: "Client rejected",
  deferred: "Deferred", waived: "Waived", scope_change_approved: "Scope change approved",
};
export const BRIEF_STATUS_LABEL: Readonly<Record<BriefStatus, string>> = {
  draft: "Draft", kept: "Kept", delegated: "Delegated", future_phase: "Future phase", declined: "Declined", superseded: "Superseded",
};
export const PARTY_LABEL: Readonly<Record<Party, string>> = { me: "You", client: "Client", third_party: "Third party", unknown: "Unknown" };

// ── Status (tone + label; the screen picks the icon) ───────────────────────

/** amber your move · blue working · green done · red broken · gray parked/quiet (src/ui/status.ts). */
export type CardStatusKey = "needs_me" | "unchecked" | "paused" | "changed" | "quiet" | "settled";
export type CardStatus = { key: CardStatusKey; tone: Tone; label: string };
const CARD_STATUS: Readonly<Record<CardStatusKey, CardStatus>> = {
  needs_me: { key: "needs_me", tone: "amber", label: "Needs you" },
  unchecked: { key: "unchecked", tone: "red", label: "Could not check" },
  paused: { key: "paused", tone: "gray", label: "Paused" },
  changed: { key: "changed", tone: "blue", label: "Changed since you looked" },
  quiet: { key: "quiet", tone: "gray", label: "Quiet" },
  settled: { key: "settled", tone: "green", label: "No action needed" },
};

/**
 * One status per card. "Could not check" is never shown as quiet: a channel DAVE
 * could not read is a different state from a channel with nothing going on.
 */
export function cardStatus(card: ChannelCard): CardStatus {
  if (card.needsMe) return CARD_STATUS.needs_me;
  if (card.check === "unchecked") return CARD_STATUS.unchecked;
  if (card.channel.state === "paused") return CARD_STATUS.paused;
  if (card.changedSinceViewed) return CARD_STATUS.changed;
  if (card.quiet) return CARD_STATUS.quiet;
  return CARD_STATUS.settled;
}

/** Quiet rows recede (dimmed). Unchecked or partly checked rows never do. */
export function recedes(card: ChannelCard): boolean {
  if (card.needsMe || card.check !== "checked") return false;
  return card.quiet || card.channel.state === "paused";
}

export type PortfolioRow = {
  id: string;
  name: string;
  /** "Client · Phase 2 (Acceptance)" */
  context: string;
  /** Current direction (objective). */
  direction: string | null;
  /** Where things stand. */
  standing: string | null;
  /** What needs me, or the contract's quiet line. */
  needsMe: string;
  status: CardStatus;
  /** Shown only when DAVE could not read everything. */
  check: { label: string; detail: string | null; tone: Tone } | null;
  acceptance: string | null;
  pinned: boolean;
  receded: boolean;
  nextDate: string | null;
};

export function portfolioRow(card: ChannelCard): PortfolioRow {
  const c = card.channel;
  const phase = card.phaseName ? `${card.phaseName}${card.stage ? ` (${STAGE_LABEL[card.stage]})` : ""}` : card.stage ? STAGE_LABEL[card.stage] : null;
  return {
    id: c.id,
    name: c.name,
    context: [c.client, phase, c.state !== "active" ? STATE_LABEL[c.state] : null].filter(Boolean).join(" · "),
    direction: card.objective,
    standing: card.standing ?? card.acceptance?.summary ?? null,
    needsMe: card.needsMe ?? NO_ACTION,
    status: cardStatus(card),
    check: card.check === "checked" ? null : { label: CHECK_LABEL[card.check], detail: card.checkDetail, tone: card.check === "unchecked" ? "red" : card.check === "no_sources" ? "gray" : "amber" },
    acceptance: card.acceptance ? acceptanceShort(card.acceptance) : null,
    pinned: c.pinned,
    receded: recedes(card),
    nextDate: card.nextDate ? card.nextDate.text : null,
  };
}

/** Rows in the owner's order exactly as the server sent them (pinned first, then position). Never re-sorted here. */
export function portfolioRows(home: PortfolioHome | null): PortfolioRow[] {
  return home ? home.cards.map(portfolioRow) : [];
}

export function portfolioNote(home: PortfolioHome): string {
  const n = home.cards.length;
  const parts = [`${n} channel${n === 1 ? "" : "s"}, in your order`];
  if (home.archivedCount) parts.push(`${home.archivedCount} archived`);
  return parts.join(" · ");
}

// ── Acceptance ─────────────────────────────────────────────────────────────

/** "2 of 3 verified · 1 failing" (agreed outcomes only; acceptance is a separate count). */
export function acceptanceShort(count: AcceptanceCount): string {
  if (count.agreed === 0) return "No agreed outcomes yet";
  const parts = [`${count.verified} of ${count.agreed} verified`];
  if (count.failing) parts.push(`${count.failing} failing`);
  if (count.accepted) parts.push(`${count.accepted} accepted by client`);
  return parts.join(" · ");
}

export function acceptanceCounts(count: AcceptanceCount): { label: string; value: number; tone: Tone }[] {
  return [
    { label: "Agreed", value: count.agreed, tone: "gray" },
    { label: "Verified", value: count.verified, tone: "green" },
    { label: "Failing", value: count.failing, tone: "red" },
    { label: "Not verified", value: count.unverified, tone: "amber" },
    { label: "Client accepted", value: count.accepted, tone: "green" },
    { label: "Deferred", value: count.deferred, tone: "gray" },
  ];
}

export const VERIFICATION_TONE: Readonly<Record<Verification, Tone>> = { verified: "green", failing: "red", partial: "amber", unverified: "gray" };

// ── Channel overview ───────────────────────────────────────────────────────

export type OverviewSection = { key: string; title: string; lines: (Line & { wouldChange?: string | null })[]; empty: string | null; tone: Tone };

/** The overview in reading order. Sections with nothing to say are dropped, except "What needs you". */
export function overviewSections(detail: ChannelDetail): OverviewSection[] {
  const u = detail.understanding;
  const since = u.changedSince.since ? "Changed since you last looked" : "What changed";
  const sections: OverviewSection[] = [
    { key: "needsMe", title: "What needs you", lines: u.needsMe, empty: NO_ACTION, tone: u.needsMe.length ? "amber" : "green" },
    { key: "waitingOn", title: "Waiting on", lines: u.waitingOn, empty: null, tone: "blue" },
    { key: "canWait", title: "Can wait", lines: u.canWait, empty: null, tone: "gray" },
    { key: "changed", title: since, lines: u.changedSince.lines, empty: null, tone: "blue" },
    { key: "risks", title: "Risks", lines: u.risks, empty: null, tone: "red" },
    { key: "uncertainties", title: "Uncertainties", lines: u.uncertainties, empty: null, tone: "violet" },
  ];
  return sections.filter((s) => s.lines.length > 0 || s.empty !== null);
}

/** "Client · why · what waiting changes" detail under one line. */
export function lineDetail(line: Line & { wouldChange?: string | null }): string | null {
  const parts = [line.party ? PARTY_LABEL[line.party] : null, line.why ?? null, line.consequence ?? null,
    line.wouldChange ? `Would change: ${line.wouldChange}` : null].filter((p): p is string => !!p);
  return parts.length ? parts.join(" · ") : null;
}

// ── Talk: what an update did, with undo per change ─────────────────────────

export type ChangeRow = { id: string; summary: string; undoable: boolean; undone: boolean };

/**
 * The change-log rows an update wrote, in the order the effect lists them.
 * Changes missing from the returned detail still get a row (summary unknown, no undo offered).
 */
export function effectChanges(effect: UpdateEffect, changes: readonly ChannelChange[]): ChangeRow[] {
  const byId = new Map(changes.map((c) => [c.id, c]));
  return effect.changeIds.map((id, i) => {
    const change = byId.get(id);
    if (!change) return { id, summary: effect.changed[i] ?? "Change", undoable: false, undone: false };
    return { id, summary: change.summary, undoable: change.undoable && !change.undoneAt, undone: !!change.undoneAt };
  });
}

/** The one-line status of a reply: interpreted or saved as a note, provisional or not. */
export function effectNote(effect: UpdateEffect): string | null {
  if (!effect.interpreted) return "DAVE could not interpret this right now, so your words were saved as a note.";
  if (effect.provisional) return "DAVE's understanding of this channel is provisional: few sources are read so far.";
  return null;
}

// ── Inputs and ids ─────────────────────────────────────────────────────────

/** A route param that is a channel id, or null. */
export function channelIdParam(value: string | string[] | undefined): string | null {
  const one = Array.isArray(value) ? value[0] : value;
  return isId("channel", one) ? one : null;
}

export const NAME_MAX = 120;
export const CLIENT_MAX = 120;
export const TALK_MAX = 4000;
export const ASK_MAX = 1000;

/** Problem with the new-channel form, or null when it can be sent. */
export function newChannelProblem(name: string, client: string): string | null {
  const n = name.trim();
  if (!n) return "Give the channel the name you use for it.";
  if (n.length > NAME_MAX) return `Keep the name under ${NAME_MAX} characters.`;
  if (client.trim().length > CLIENT_MAX) return `Keep the client under ${CLIENT_MAX} characters.`;
  return null;
}

export function newChannelBody(name: string, client: string): { name: string; client: string | null; kind: "client" | "internal" } {
  const c = client.trim();
  return { name: name.trim(), client: c || null, kind: c ? "client" : "internal" };
}

/** Words sent with a photo when the owner typed nothing. */
export const PHOTO_NOTE_TEXT = "Photo of a handwritten note.";
export const CATCH_ME_UP = "Catch me up";
