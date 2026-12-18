import type { MeetingItem, MeetingRow, MeetingsState, SyncRun } from "../meetings/types.ts";

/** Buckets for the promise list. Uses the browser's local calendar day, like the rest of the UI. */
export type PromiseGroup = "overdue" | "due_soon" | "open" | "looks_done";
export const PROMISE_GROUPS: readonly { id: PromiseGroup; label: string }[] = [
  { id: "overdue", label: "Overdue" },
  { id: "due_soon", label: "Due soon" },
  { id: "open", label: "Open" },
  { id: "looks_done", label: "Looks done?" },
];

const localDay = (date: Date): string =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;

export function promiseGroup(item: Pick<MeetingItem, "status" | "dueDate">, now: Date): PromiseGroup {
  if (item.status === "looks_done") return "looks_done";
  if (item.dueDate) {
    const today = localDay(now);
    if (item.dueDate < today) return "overdue";
    const soon = new Date(now); soon.setDate(soon.getDate() + 2);
    if (item.dueDate <= localDay(soon)) return "due_soon";
  }
  return "open";
}

/** Groups promises in display order; within a group, earliest due date first, then newest meeting. */
export function groupPromises(items: readonly MeetingItem[], now: Date): { id: PromiseGroup; label: string; items: MeetingItem[] }[] {
  const order = (a: MeetingItem, b: MeetingItem): number =>
    (a.dueDate ?? "9999").localeCompare(b.dueDate ?? "9999") || b.meetingAt.localeCompare(a.meetingAt) || a.id.localeCompare(b.id);
  return PROMISE_GROUPS.map(group => ({ ...group, items: items.filter(i => promiseGroup(i, now) === group.id).sort(order) }))
    .filter(group => group.items.length > 0);
}

export const MEETING_STATUS_LABELS: Record<MeetingRow["status"], string> = {
  waiting: "Waiting for transcript",
  unavailable: "Transcript unavailable",
  skipped: "Skipped",
  imported: "Imported, not analyzed",
  analyzed: "Analyzed",
  failed: "Analysis failed",
  forgotten: "Forgotten",
};

export const ITEM_KIND_LABELS: Record<MeetingItem["kind"], string> = {
  commitment: "Your promise",
  suggestion: "Client suggestion",
  pain_point: "Client pain point",
  decision: "Decision",
};
/** Kind labels for tentative items (ideas), which must never read as promises or agreed decisions. */
export const IDEA_KIND_LABELS: Record<MeetingItem["kind"], string> = {
  commitment: "Something you might do",
  suggestion: "Client suggestion",
  pain_point: "Client pain point",
  decision: "Option discussed",
};

export const ITEM_STATUS_LABELS: Record<MeetingItem["status"], string> = {
  open: "Open",
  planned: "Agent run planned",
  looks_done: "Looks done?",
  done: "Done",
  dropped: "Dropped",
};

/** Selective meetings: the heading for maybes and brainstormed ideas. They are kept, but never count as promises. */
export const IDEAS_LABEL = "Ideas mentioned (not promises)";

/** Firm items (promises, asks, agreed decisions) and ideas, each keeping its order. */
export function splitByStrength<T extends Pick<MeetingItem, "strength">>(items: readonly T[]): { firm: T[]; ideas: T[] } {
  return { firm: items.filter(i => i.strength !== "tentative"), ideas: items.filter(i => i.strength === "tentative") };
}

/** Only firm items: ideas never appear in promise or ask lists, or in counts. */
export const firmOnly = <T extends Pick<MeetingItem, "strength">>(items: readonly T[]): T[] => splitByStrength(items).firm;

/** "Oct 21". A date-only due date ("2026-10-21") is a local calendar day; Date.parse would read it as UTC midnight
 * and show the day before anywhere west of UTC. Full timestamps are shown in local time. */
export function shortDay(value: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  const d = m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : new Date(Date.parse(value));
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleDateString([], { month: "short", day: "numeric" });
}

/** "1:35" or "1:02:03": where in the recording an item was said. */
export function timestamp(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = String(s % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${r}` : `${m}:${r}`;
}

/** One plain sentence for the Fathom card's state. */
export function connectionSummary(state: MeetingsState): string {
  if (state.key.storageError) return "The macOS Keychain is not available, so DAVE cannot read your Fathom key.";
  if (!state.key.saved) return "Not connected.";
  if (state.key.state === "invalid") return "Fathom rejected the saved key.";
  if (!state.settings.connectedAt) return "Key saved but not confirmed yet.";
  if (!state.settings.fathomEmail) return "Connected. Enter your Fathom email to start importing.";
  if (state.settings.paused) return "Connected. Automatic import is paused.";
  if (state.sync.running) return "Checking Fathom now…";
  return "Connected. DAVE checks Fathom every 5 minutes.";
}

export function runSummary(run: SyncRun): string {
  const s = run.stats;
  const parts = [
    s.added ? `${s.added} new` : "",
    s.transcripts ? `${s.transcripts} transcript${s.transcripts === 1 ? "" : "s"}` : "",
    s.skipped ? `${s.skipped} skipped` : "",
    s.unavailable ? `${s.unavailable} unavailable` : "",
  ].filter(Boolean);
  const outcome = run.outcome === "ok" ? "Finished" : run.outcome === "partial" ? "Partly finished" : run.outcome === "skipped" ? "Skipped" : "Failed";
  return `${outcome}${parts.length ? `: ${parts.join(", ")}` : run.outcome === "ok" ? ": nothing new" : ""}${run.error ? `. ${run.error}` : ""}`;
}

/** People for an avatar stack: named first (stable order), at most `max`, plus how many more. Never invents names. */
export function attendeeFaces(attendees: readonly { name: string | null; email: string | null }[], max = 4): { faces: { key: string; name: string }[]; more: number } {
  const seen = new Set<string>(), all: { key: string; name: string }[] = [];
  for (const a of attendees) {
    const key = (a.email ?? a.name ?? "").trim().toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key); all.push({ key, name: a.name?.trim() || a.email || key });
  }
  return { faces: all.slice(0, max), more: Math.max(0, all.length - max) };
}

/** External company domains (sorted, unique) for badges. */
export function companyDomains(attendees: readonly { external?: boolean; domain: string | null }[]): string[] {
  return [...new Set(attendees.filter(a => a.external && a.domain).map(a => (a.domain ?? "").toLowerCase()))].sort();
}

/** Meetings grouped by local day, newest day first, keeping the input order inside a day. */
export function meetingDays<T extends { startedAt: string | null; createdAt: string }>(meetings: readonly T[]): { day: string; label: string; meetings: T[] }[] {
  const groups = new Map<string, T[]>();
  for (const m of meetings) {
    const d = new Date(Date.parse(m.startedAt ?? m.createdAt));
    const day = Number.isNaN(d.getTime()) ? "unknown" : localDay(d);
    groups.set(day, [...(groups.get(day) ?? []), m]);
  }
  return [...groups.entries()].sort((a, b) => b[0].localeCompare(a[0])).map(([day, list]) => ({
    day, meetings: list,
    label: day === "unknown" ? "Date unknown" : shortDay(day) && new Date(`${day}T12:00:00`).toLocaleDateString([], { weekday: "long", month: "short", day: "numeric" }),
  }));
}

/** How far back the promise and ask lists look, by when the meeting happened (local calendar days). */
export type ItemWindow = "today" | "week" | "month" | "all";
export const ITEM_WINDOWS: readonly { id: ItemWindow; label: string; phrase: string }[] = [
  { id: "today", label: "Today", phrase: "today" },
  { id: "week", label: "7 days", phrase: "in the last 7 days" },
  { id: "month", label: "30 days", phrase: "in the last 30 days" },
  { id: "all", label: "All time", phrase: "all time" },
];
const WINDOW_DAYS: Record<Exclude<ItemWindow, "all">, number> = { today: 0, week: 6, month: 29 };

/** The first local instant inside the window, or null for all time. */
export function windowStart(window: ItemWindow, now: Date): Date | null {
  if (window === "all") return null;
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  start.setDate(start.getDate() - WINDOW_DAYS[window]);
  return start;
}

const haystack = (i: Pick<MeetingItem, "companies" | "meetingTitle" | "projectName" | "text" | "deliverable" | "speaker">): string =>
  [...i.companies, i.meetingTitle, i.projectName ?? "", i.text, i.deliverable ?? "", i.speaker].join("\n").toLowerCase();

/** Every word of the search must appear in the item's companies, meeting, project, wording or speaker. */
export function matchesSearch(item: Pick<MeetingItem, "companies" | "meetingTitle" | "projectName" | "text" | "deliverable" | "speaker">, search: string): boolean {
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const text = haystack(item);
  return words.every(w => text.includes(w));
}

export function inWindow(meetingAt: string, window: ItemWindow, now: Date): boolean {
  const start = windowStart(window, now);
  if (!start) return true;
  const at = Date.parse(meetingAt);
  return !Number.isNaN(at) && at >= start.getTime();
}

/** Items from meetings in the window that match the search. */
export function filterItems<T extends MeetingItem>(items: readonly T[], filter: { window: ItemWindow; search: string }, now: Date): T[] {
  return items.filter(i => inWindow(i.meetingAt, filter.window, now) && matchesSearch(i, filter.search));
}

/** How many items each window would show for this search, for the window buttons. */
export function windowCounts(items: readonly MeetingItem[], search: string, now: Date): Record<ItemWindow, number> {
  const out = { today: 0, week: 0, month: 0, all: 0 } as Record<ItemWindow, number>;
  for (const i of items) {
    if (!matchesSearch(i, search)) continue;
    for (const w of ITEM_WINDOWS) if (inWindow(i.meetingAt, w.id, now)) out[w.id] += 1;
  }
  return out;
}

/** Companies and projects behind these items, most items first, for one-click filter chips. Case-insensitive, first spelling kept.
 * Projects count too: many calls ("Impromptu Zoom Meeting") have no company attached but are filed under a project. */
export function companyChoices(items: readonly Pick<MeetingItem, "companies" | "projectName">[], max = 8): { name: string; count: number }[] {
  const counts = new Map<string, { name: string; count: number }>();
  for (const i of items) for (const c of new Set([...i.companies, i.projectName ?? ""].map(x => x.trim()).filter(Boolean))) {
    const key = c.toLowerCase();
    const entry = counts.get(key) ?? { name: c, count: 0 };
    entry.count += 1; counts.set(key, entry);
  }
  return [...counts.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)).slice(0, max);
}

/** Items grouped under their meeting, newest meeting first, in the order they were said. */
export function itemsByMeeting<T extends MeetingItem>(items: readonly T[]): { recordingId: string; title: string; at: string; url: string | null; companies: string[]; items: T[] }[] {
  const groups = new Map<string, { recordingId: string; title: string; at: string; url: string | null; companies: string[]; items: T[] }>();
  for (const i of items) {
    const g = groups.get(i.recordingId) ?? { recordingId: i.recordingId, title: i.meetingTitle, at: i.meetingAt, url: i.meetingUrl, companies: i.companies, items: [] };
    g.items.push(i); groups.set(i.recordingId, g);
  }
  return [...groups.values()]
    .map(g => ({ ...g, items: [...g.items].sort((a, b) => a.atSeconds - b.atSeconds || a.id.localeCompare(b.id)) }))
    .sort((a, b) => b.at.localeCompare(a.at) || a.recordingId.localeCompare(b.recordingId));
}

/** "3 promises from 2 meetings today with “triten”" — one plain line saying what the list covers. */
export function filterSummary(shown: number, meetings: number, noun: [string, string], window: ItemWindow, search: string): string {
  const what = `${shown} ${shown === 1 ? noun[0] : noun[1]}`;
  const from = shown ? ` from ${meetings} meeting${meetings === 1 ? "" : "s"}` : "";
  const when = ITEM_WINDOWS.find(w => w.id === window)?.phrase ?? "";
  const q = search.trim() ? ` matching “${search.trim()}”` : "";
  return `${what}${from} ${when}${q}`;
}

export const parseWindow = (value: unknown): ItemWindow =>
  value === "today" || value === "week" || value === "month" || value === "all" ? value : "week";
