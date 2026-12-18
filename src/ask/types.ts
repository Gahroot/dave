/**
 * Ask Meetings: the conversational meeting-intelligence API contract.
 * Type-only (no Node imports) so the browser bundle can use it.
 * Separate from the project-management features: it only reads meetings and
 * DAVE's project records, and writes only its own threads, collections and findings.
 */

/** A filter narrows which meetings an answer may draw on. Every field is optional; empty means "all meetings". */
export type AskFilter = {
  /** Company names (Fathom CRM matches) or external email domains, e.g. "acme.com". OR-ed. */
  companies?: string[];
  /** DAVE project ids. OR-ed. */
  projectIds?: string[];
  /** Participant emails or display names. OR-ed. */
  participants?: string[];
  /** Topic words or phrases; meetings must mention at least one. */
  topics?: string[];
  /** Inclusive ISO dates (YYYY-MM-DD). */
  from?: string | null;
  to?: string | null;
  /** Saved collection ids. Meetings in any of them. */
  collectionIds?: string[];
  /** Explicit Fathom recording ids. */
  recordingIds?: string[];
};

/** Answer styles. "auto" lets DAVE pick from the question. */
export type AskMode = 'auto' | 'synthesis' | 'timeline' | 'decisions' | 'commitments' | 'questions' | 'relationship' | 'themes' | 'prep';

export const ASK_MODES: readonly { id: AskMode; label: string; prompt: string }[] = [
  { id: 'synthesis', label: 'Summarize', prompt: 'What are the key takeaways across these meetings?' },
  { id: 'timeline', label: 'Timeline', prompt: 'Give me a chronological timeline of what happened.' },
  { id: 'decisions', label: 'Decisions', prompt: 'What was decided, and how did those decisions change over time?' },
  { id: 'commitments', label: 'Commitments', prompt: 'Who committed to what, by when, and what is still open?' },
  { id: 'questions', label: 'Open questions', prompt: 'Which questions or issues are still unresolved?' },
  { id: 'relationship', label: 'Relationship', prompt: 'How is the relationship going: who is involved, what do they care about, and how has the tone changed?' },
  { id: 'themes', label: 'Themes', prompt: 'What themes keep coming up across these meetings?' },
  { id: 'prep', label: 'Prep me', prompt: 'Prepare me for my next meeting: context, open items, risks and suggested talking points.' },
];

/** One piece of evidence an answer may cite as [E<n>]. Always a real transcript excerpt or a stored meeting item. */
export type AskSource = {
  /** "E1", "E2", ... in the order given to the model. */
  ref: string;
  recordingId: string;
  meetingTitle: string;
  /** ISO start of the meeting. */
  meetingAt: string;
  /** Seconds from recording start, and "HH:MM:SS". */
  atSeconds: number;
  time: string;
  speaker: string | null;
  /** The excerpt shown to the user (trimmed transcript text or the item's quote). */
  excerpt: string;
  kind: 'transcript' | 'decision' | 'commitment' | 'suggestion' | 'pain_point' | 'summary' | 'delivery' | 'file';
  /** Fathom playback link at this moment (https://fathom.video/...?...timestamp=N), or null when unknown. */
  url: string | null;
  /** kind 'file': the shared document this excerpt comes from (meetingTitle is the file name, time the page). */
  documentId?: string;
};

/** What the answer could and could not see. Shown under every answer. */
export type AskCoverage = {
  /** Meetings matching the filter (with or without transcripts). */
  inScope: number;
  /** Of those, how many have a searchable transcript. */
  searchable: number;
  /** Meetings that contributed at least one excerpt to the model. */
  used: number;
  /** Meetings actually cited in the answer. */
  cited: number;
  /** Earliest and latest meeting in scope (ISO), null when none. */
  from: string | null;
  to: string | null;
  /** Meetings in scope still waiting for a transcript, or not yet backfilled. */
  pending: number;
  /** True when relevant material was dropped to fit the budget. */
  truncated: boolean;
  /** Plain-language notes, e.g. "3 meetings have no transcript yet". */
  notes: string[];
};

export type AskMessage = {
  id: string;
  threadId: string;
  role: 'user' | 'assistant';
  /** Markdown. Assistant text cites sources as [E1], [E2]. */
  content: string;
  mode: AskMode;
  /** Filter in force for this turn (user and assistant turns). */
  filter: AskFilter;
  /** Assistant only; [] for user turns. */
  sources: AskSource[];
  coverage: AskCoverage | null;
  /** Assistant only: refs the answer cited that matched no source (stripped from content, reported here). */
  invalidRefs: string[];
  /** Assistant only: included DAVE's delivery records (read-only reconciliation). */
  reconciled: boolean;
  status: 'complete' | 'error' | 'cancelled';
  error: string | null;
  createdAt: string;
  elapsedMs: number | null;
};

export type AskThreadSummary = { id: string; title: string; filter: AskFilter; updatedAt: string; createdAt: string; messageCount: number; pinned: boolean };
export type AskThread = AskThreadSummary & { messages: AskMessage[] };

export type AskCollection = { id: string; name: string; description: string; filter: AskFilter; recordingIds: string[]; meetingCount: number; createdAt: string; updatedAt: string };

export type AskFinding = {
  id: string;
  title: string;
  /** Markdown, citations as [E<n>] resolved against `sources`. */
  body: string;
  sources: AskSource[];
  threadId: string | null;
  messageId: string | null;
  tags: string[];
  createdAt: string;
  updatedAt: string;
};

/** A person the owner has met, for the "Meetings with…" autocomplete. `key` goes into AskFilter.participants. */
export type AskPerson = { key: string; name: string; email: string | null; meetings: number; lastAt: string; companies: string[] };

/** Options the filter bar offers, computed from stored meetings. */
export type AskFacets = {
  companies: { name: string; meetings: number }[];
  projects: { id: string; name: string; meetings: number }[];
  participants: { name: string; email: string | null; meetings: number }[];
  collections: { id: string; name: string; meetings: number }[];
  range: { from: string | null; to: string | null };
};

/** Library state: how much of the Fathom history is in and searchable. */
export type AskLibraryStatus = {
  connected: boolean;
  openAIConnected: boolean;
  meetings: number;
  searchable: number;
  waiting: number;
  backfill: { done: boolean; lastRunAt: string | null; error: string | null; oldest: string | null };
};

/** Meetings matching a filter: the first 200 (newest first) plus totals over all of them. */
export type AskScope = { meetings: AskMeetingRef[]; total: number; searchable: number; waiting: number; from: string | null; to: string | null };

/** A meeting row for the "meetings in scope" list. */
export type AskMeetingRef = { recordingId: string; title: string; at: string; companies: string[]; participants: string[]; projectName: string | null; searchable: boolean; url: string | null };

/**
 * Streaming: POST /api/ask/threads/:id/messages responds with NDJSON lines (content-type application/x-ndjson):
 *   {"type":"start","userMessage":AskMessage,"assistantId":string,"sources":AskSource[],"coverage":AskCoverage}
 *     (the assistant message is always persisted under assistantId, also when stopped or failed)
 *   {"type":"delta","text":"..."}           (zero or more)
 *   {"type":"done","message":AskMessage}    (final, persisted assistant message, citations validated)
 *   {"type":"error","error":"plain text","message":AskMessage|null}
 */
export type AskStreamEvent =
  | { type: 'start'; userMessage: AskMessage; assistantId: string; sources: AskSource[]; coverage: AskCoverage }
  | { type: 'delta'; text: string }
  | { type: 'done'; message: AskMessage }
  | { type: 'error'; error: string; message: AskMessage | null };

/*
 * HTTP API (all under /api/ask, guarded like /api/meetings: JSON bodies, CSRF header x-dave-csrf from GET /api/security/csrf):
 *   GET  /api/ask/status                       -> AskLibraryStatus
 *   GET  /api/ask/facets                       -> AskFacets
 *   GET  /api/ask/people?q=jan&limit=8         -> { people: AskPerson[] }  (name/email autocomplete, best matches first;
 *                                                  empty q = people met most often and most recently)
 *   GET  /api/ask/meetings?q=acme&limit=20     -> { meetings: AskMeetingRef[] }  (pick one meeting; newest first)
 *   POST /api/ask/scope        {filter}        -> AskScope
 *   GET  /api/ask/threads                      -> { threads: AskThreadSummary[] }
 *   POST /api/ask/threads      {title?, filter?} -> AskThread
 *   GET  /api/ask/threads/:id                  -> AskThread
 *   POST /api/ask/threads/:id  {title?, filter?, pinned?} -> AskThreadSummary
 *   POST /api/ask/threads/:id/delete           -> { ok: true }
 *   POST /api/ask/threads/:id/messages {text, mode?, filter?, reconcile?} -> NDJSON stream (see above)
 *   POST /api/ask/threads/:id/cancel           -> { ok: true }   (stops the running answer)
 *   GET  /api/ask/collections                  -> { collections: AskCollection[] }
 *   POST /api/ask/collections  {name, description?, filter?, recordingIds?} -> AskCollection
 *   POST /api/ask/collections/:id {name?, description?, filter?, recordingIds?} -> AskCollection
 *   POST /api/ask/collections/:id/delete       -> { ok: true }
 *   GET  /api/ask/findings                     -> { findings: AskFinding[] }
 *   POST /api/ask/findings     {title, body, messageId?, tags?} -> AskFinding   (sources copied from the message when messageId given)
 *   POST /api/ask/findings/:id {title?, body?, tags?} -> AskFinding
 *   POST /api/ask/findings/:id/delete          -> { ok: true }
 * Errors: non-2xx with { error: string }.
 */
