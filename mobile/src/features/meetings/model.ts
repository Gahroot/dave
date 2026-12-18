/**
 * Pure helpers for the phone's Meetings and Connections screens. No React
 * Native imports: mirrors the decisions made inline in the web components
 * (src/ui/sections/Meeting*.tsx, FathomConnection.tsx).
 */
import type { Disclosure, ItemKind, MeetingDetail, MeetingItem, MeetingRow, MeetingsState } from "../../../../src/meetings/types.ts";
import { CONNECTION, type StatusSpec } from "../../../../src/ui/status.ts";

/** Fathom recording ids are digits only. */
export function recordingId(value: string | string[] | undefined): string | null {
  const one = Array.isArray(value) ? value[0] : value;
  return one && /^\d{1,20}$/.test(one) ? one : null;
}

export function day(iso: string): string {
  const t = Date.parse(iso);
  return Number.isNaN(t) ? "" : new Date(t).toLocaleDateString([], { month: "short", day: "numeric" });
}

export function meetingWhen(iso: string, weekday = false): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "";
  return new Date(t).toLocaleString([], { ...(weekday ? { weekday: "short" } : {}), month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

export function durationMinutes(m: Pick<MeetingRow, "startedAt" | "endedAt">): number | null {
  if (!m.startedAt || !m.endedAt) return null;
  const minutes = Math.round((Date.parse(m.endedAt) - Date.parse(m.startedAt)) / 60_000);
  return Number.isFinite(minutes) && minutes > 0 ? minutes : null;
}

export function dueText(item: Pick<MeetingItem, "dueDate" | "duePhrase">): string {
  if (item.dueDate) return `Due ${day(item.dueDate)}${item.duePhrase ? ` (“${item.duePhrase}”)` : ""}`;
  return item.duePhrase ? `“${item.duePhrase}”` : "";
}

/** The status note shows when it explains a suggestion, a plan, or a non-model change. */
export function showStatusNote(item: MeetingItem): boolean {
  return !!item.statusNote && (item.status === "looks_done" || item.status === "planned" || item.statusSource !== "model");
}

export function meetingCountsText(m: MeetingRow): string {
  const asks = m.counts.pain_point + m.counts.suggestion;
  return `${m.counts.commitment} promise${m.counts.commitment === 1 ? "" : "s"}, ${asks} client ask${asks === 1 ? "" : "s"}`;
}

export const KIND_ORDER: readonly ItemKind[] = ["commitment", "pain_point", "suggestion", "decision"];
export function itemsByKind(items: readonly MeetingItem[]): { kind: ItemKind; items: MeetingItem[] }[] {
  return KIND_ORDER.map((kind) => ({ kind, items: items.filter((i) => i.kind === kind) })).filter((g) => g.items.length > 0);
}

export function attendeeText(detail: Pick<MeetingDetail, "attendees">): string {
  return detail.attendees.map((a) => a.name ?? a.email ?? "Unknown").join(", ") || "No attendee data";
}

/** Polling runs only while a sync or analysis is running. */
export function meetingsActive(state: MeetingsState | null): boolean {
  return !!state && (state.sync.running || !!state.analysis.running || state.analysis.queued.length > 0);
}

export function fathomConnected(state: MeetingsState | null): boolean {
  return !!state?.key.saved && !!state.settings.connectedAt;
}

export function analysisMarkText(state: MeetingsState): string {
  const a = state.analysis;
  if (a.running) return `Analyzing${a.queued.length ? `, ${a.queued.length} waiting` : ""}`;
  return a.on ? "Analysis on" : a.consentOutdated ? "Analysis paused" : "Analysis off";
}

/** Consent bodies: per-meeting consent only covers the first disclosure section, like the web. */
export function consentDisclosure(d: Disclosure): Disclosure {
  return { ...d, sections: d.sections.slice(0, 1) };
}

/**
 * Body for an analyze/reanalyze call. Consent is sent only when the owner
 * agreed to the disclosure version shown; automatic analysis sends none.
 */
export function consentBody(consented: boolean, state: MeetingsState | null): { consentVersion?: string } {
  return consented && state ? { consentVersion: state.analysis.disclosure.version } : {};
}

export function fathomMark(state: MeetingsState | null): StatusSpec {
  if (!state) return CONNECTION.pending;
  if (state.key.storageError || state.key.state === "invalid") return CONNECTION["invalid-key"];
  if (!state.key.saved || !state.settings.connectedAt) return CONNECTION.disconnected;
  if (state.sync.lastError) return { ...CONNECTION.error, label: "Connected, last check failed" };
  return state.settings.paused ? CONNECTION.paused : CONNECTION.connected;
}

export function analysisStatusText(a: MeetingsState["analysis"]): string {
  const base = a.on ? "On: new meetings are analyzed automatically."
    : a.consentOutdated ? "Paused: what DAVE sends has changed. Review it to turn analysis back on."
    : "Off: meetings are imported but not analyzed. You can still analyze one meeting at a time.";
  return `${base}${a.on && !a.openAIConnected ? " OpenAI is not connected, so nothing is sent. Connect or restore it above." : ""}`;
}

export function syncProblemText(sync: MeetingsState["sync"], now: Date): string | null {
  if (!sync.lastError) return null;
  const until = sync.backoffUntil ? Date.parse(sync.backoffUntil) : NaN;
  const retry = !Number.isNaN(until) && until > now.getTime()
    ? ` DAVE tries again automatically after ${new Date(until).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}.` : "";
  return `Last problem: ${sync.lastError}.${retry}`;
}

export const splitList = (value: string): string[] => value.split(",").map((v) => v.trim()).filter(Boolean);

/** Where a history hit opens on the phone: meetings open their detail; other kinds are read in place. */
export function hitHref(hit: { kind: string; id: string; link: string | null }): `/meetings/${string}` | null {
  if (hit.kind === "meeting" && /^\d{1,20}$/.test(hit.id)) return `/meetings/${hit.id}`;
  const rec = hit.link?.match(/[?&]rec=(\d{1,20})(?:&|$)/)?.[1];
  return rec ? `/meetings/${rec}` : null;
}
