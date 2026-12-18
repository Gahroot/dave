import { isId, STAGES, type Stage } from "../channels/types.ts";

/**
 * Hash navigation. Five destinations: the portfolio home, one channel, the Library (history search, meetings and
 * Ask meetings), Settings and the full-page Talk to DAVE. Old destinations redirect (see `legacyRedirect`).
 * URL state contains navigation and filters only; unknown parameters never survive normalisation.
 */
export type Destination = "home" | "channel" | "library" | "settings" | "voice";
export type ChannelView = "overview" | "acceptance" | "client" | "commercials" | "work" | "sources";
export const CHANNEL_VIEWS: readonly ChannelView[] = ["overview", "acceptance", "client", "commercials", "work", "sources"];
export type LibrarySection = "search" | "meetings" | "ask";
export const LIBRARY_SECTIONS: readonly LibrarySection[] = ["search", "meetings", "ask"];
export type MeetingSection = "list" | "instructions";
export type SettingsSection = "connections" | "diagnostics";
/** Old hashes, still accepted by `routeLink` so older links (and server-built links) keep working via the redirect. */
export type LegacyDestination = "focus" | "queue" | "projects" | "agents" | "meetings" | "cleanup" | "connections" | "issues" | "ask" | "delivery";

/** Home filters, kept in the URL so returning home preserves the owner's chosen focus. */
export type HomeFilters = { group: string | null; stage: Stage | null; needsMe: boolean; upcoming: boolean; waitingOnClient: boolean; archived: boolean };
export const NO_FILTERS: HomeFilters = { group: null, stage: null, needsMe: false, upcoming: false, waitingOnClient: false, archived: false };

const DESTINATIONS = new Set<string>(["home", "channel", "library", "settings", "voice"]);
const askThreadId = (value: string | null): string | null => value && /^at-[0-9a-f]{24}$/.test(value) ? value : null;
/** Fathom recording ids are digits only. */
const recordingId = (value: string | null): string | null => value && /^\d{1,20}$/.test(value) ? value : null;
const oneOf = <T extends string>(value: string | null, allowed: readonly T[], fallback: T): T => allowed.includes(value as T) ? value as T : fallback;
/** Group names are the owner's words: printable, bounded. */
const groupName = (value: string | null): string | null => {
  const clean = (value ?? "").replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 80);
  return clean || null;
};

function split(hash: string): { path: string; query: URLSearchParams } {
  const [path = "", search = ""] = hash.replace(/^#/, "").split("?");
  return { path, query: new URLSearchParams(search) };
}

/**
 * Old destinations open their replacement: Focus, Inbox, Projects, Clean up, Delivery and the Agent desk open home;
 * Meetings and Ask open the Library (keeping the open meeting or thread); Connections and Diagnostics open Settings.
 * Returns the new hash, or null when the hash is already current.
 */
export function legacyRedirect(hash: string): string | null {
  const { path, query } = split(hash);
  const [base = ""] = path.split("/");
  if (base === "") return "#home";
  if (["focus", "queue", "projects", "cleanup", "delivery", "agents", "today", "inbox"].includes(base)) return "#home";
  if (base === "meetings") {
    const rec = recordingId(query.get("rec"));
    return libraryLink("meetings", { rec, view: query.get("section") === "instructions" ? "instructions" : null });
  }
  if (base === "ask") return libraryLink("ask", { thread: askThreadId(query.get("thread")) });
  if (base === "connections") return "#settings";
  if (base === "issues") return settingsLink("diagnostics");
  if (!DESTINATIONS.has(base)) return "#home";
  return null;
}

export function parseHomeFilters(query: URLSearchParams): HomeFilters {
  const stage = query.get("stage");
  return {
    group: groupName(query.get("group")),
    stage: STAGES.includes(stage as Stage) ? stage as Stage : null,
    needsMe: query.get("needs") === "1",
    upcoming: query.get("dates") === "1",
    waitingOnClient: query.get("client") === "1",
    archived: query.get("archived") === "1",
  };
}

export function parseRoute(hash: string) {
  const { path, query } = split(hash);
  const [base = "", rawId, ...rest] = path.split("/");
  const destination: Destination = DESTINATIONS.has(base) ? base as Destination : "home";
  const channelId = destination === "channel" && isId("channel", rawId) && !rest.length ? rawId : null;
  const section: LibrarySection = destination === "library" ? oneOf(query.get("section"), LIBRARY_SECTIONS, "search") : "search";
  return {
    destination,
    /** The canonical hash when this one is retired or empty. */
    redirect: legacyRedirect(hash),
    channelId,
    view: oneOf(query.get("view"), CHANNEL_VIEWS, "overview"),
    /** Just created: the Sources view opens as setup. */
    setup: destination === "channel" && query.get("setup") === "1",
    section,
    meetings: oneOf(query.get("view"), ["list", "instructions"] as const, "list") as MeetingSection,
    rec: destination === "library" && section === "meetings" ? recordingId(query.get("rec")) : null,
    thread: destination === "library" && section === "ask" ? askThreadId(query.get("thread")) : null,
    q: destination === "library" ? (query.get("q") ?? "").slice(0, 500) : "",
    settings: oneOf(query.get("section"), ["connections", "diagnostics"] as const, "connections") as SettingsSection,
    filters: destination === "home" ? parseHomeFilters(query) : NO_FILTERS,
    invalidSelection: (destination === "channel" && !channelId) ||
      (destination === "library" && query.has("rec") && !recordingId(query.get("rec"))) ||
      (destination === "library" && query.has("thread") && !askThreadId(query.get("thread"))),
  };
}
export type Route = ReturnType<typeof parseRoute>;

const build = (path: string, values: Record<string, string | boolean | null | undefined>) => {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(values)) if (value !== undefined && value !== null && value !== false && value !== "") params.set(key, value === true ? "1" : value);
  return `#${path}${params.size ? `?${params}` : ""}`;
};

export function homeLink(filters: Partial<HomeFilters> = {}): string {
  const f = { ...NO_FILTERS, ...filters };
  return build("home", { group: groupName(f.group), stage: f.stage, needs: f.needsMe, dates: f.upcoming, client: f.waitingOnClient, archived: f.archived });
}
export function channelLink(id: string, view: ChannelView = "overview", extra: { setup?: boolean } = {}): string {
  return build(`channel/${encodeURIComponent(id)}`, { view: view === "overview" ? null : view, setup: extra.setup });
}
export function libraryLink(section: LibrarySection = "search", values: { rec?: string | null; thread?: string | null; q?: string | null; view?: MeetingSection | null } = {}): string {
  return build("library", {
    section: section === "search" ? null : section,
    rec: section === "meetings" ? values.rec : null,
    view: section === "meetings" && values.view === "instructions" ? "instructions" : null,
    thread: section === "ask" ? values.thread : null,
    q: section === "search" ? values.q : null,
  });
}
export function settingsLink(section: SettingsSection = "connections"): string {
  return build("settings", { section: section === "connections" ? null : section });
}

/**
 * Generic link builder kept for older callers (e.g. server-built voice links). Legacy destinations produce their old
 * hash, which the app redirects on arrival. For "channel", the third argument is the channel id.
 */
export function routeLink(destination: Destination | LegacyDestination, values: Record<string, string | boolean | null | undefined> = {}, id?: string | null): string {
  if (destination === "channel") return id && isId("channel", id) ? channelLink(id, oneOf(values.view as string ?? null, CHANNEL_VIEWS, "overview")) : "#home";
  if (destination === "agents" && id && /^[a-f0-9-]{36}$/.test(id)) return build(`agents/${id}`, values);
  return build(destination, values);
}

/** Only in-app hashes of current destinations; no external URLs, no nested returns. */
export function safeReturn(value: string | null): string | null {
  if (!value || value.length > 2000 || !/^#(home|channel|library|settings|voice)(\?|\/|$)/.test(value)) return null;
  const route = parseRoute(value);
  if (route.invalidSelection) return null;
  if (route.destination === "home") return homeLink(route.filters);
  if (route.destination === "channel" && route.channelId) return channelLink(route.channelId, route.view);
  if (route.destination === "library") return libraryLink(route.section, { rec: route.rec, thread: route.thread, q: route.q, view: route.meetings });
  if (route.destination === "settings") return settingsLink(route.settings);
  return "#voice";
}
