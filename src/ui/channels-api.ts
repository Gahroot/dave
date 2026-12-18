import type {
  AcceptanceView, AddSourceInput, AskResponse, Brief, BriefingRequest, BriefingResponse, BriefStatus, Catalog, Channel, ChannelDetail,
  CommercialEvent, CommercialView, ConsolidateRequest, ConsolidateResponse, DecisionKind, EvidenceKind, EvidenceResult, Fact, FeedbackItem,
  HistoryHit, LegacyPreview, Line, OutcomeBasis, Party, PhaseStatus, PortfolioHome, Reminder, ReviewPackage, SourceRole, Stage, TalkRequest,
  TalkResponse, Term,
} from "../channels/types.ts";

/**
 * Browser client for every channel route in src/channels/types.ts. Same fetch/CSRF pattern as ask-api.ts:
 * same-origin, the token from /api/security/csrf on every write (refetched after a 403), 30 s timeouts.
 * Mutations are never retried automatically.
 */
export class ChannelRequestError extends Error {
  status: number;
  constructor(message: string, status: number) { super(message); this.status = status; }
}

let csrf: Promise<string> | undefined;
const token = (): Promise<string> => {
  csrf ??= fetch("/api/security/csrf", { mode: "same-origin", credentials: "same-origin", cache: "no-store", signal: AbortSignal.timeout(15_000) })
    .then(async r => { if (!r.ok) throw new Error("Security bootstrap failed. Retry when ready."); return (await r.json() as { token: string }).token; })
    .catch((e: unknown) => { csrf = undefined; throw e; });
  return csrf;
};

type Method = "GET" | "POST" | "PATCH";

/** Plain words for each failure; the server's own message wins when it sent one. */
export function errorMessage(status: number, serverMessage: string | null | undefined): string {
  if (serverMessage) return status === 503 ? `${serverMessage} Your words are kept.` : serverMessage;
  if (status === 404) return "DAVE could not find that. It may have been removed, or this server does not have channels yet.";
  if (status === 409) return "That changed since you loaded it. Reload and try again.";
  if (status === 503) return "DAVE's model is unavailable right now. Your words are kept; try again later.";
  if (status === 400) return "DAVE could not use that input. Check it and try again.";
  return `Request failed (${status}). Retry when ready.`;
}

async function call<T>(method: Method, url: string, body?: unknown, signal?: AbortSignal, timeoutMs = 30_000): Promise<T> {
  const headers: Record<string, string> = {};
  if (method !== "GET") { headers["x-dave-csrf"] = await token(); headers["content-type"] = "application/json"; }
  const timeout = AbortSignal.timeout(timeoutMs);
  let response: Response;
  try {
    response = await fetch(url, { method, mode: "same-origin", credentials: "same-origin", cache: "no-store", headers, body: method === "GET" ? undefined : JSON.stringify(body ?? {}), signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
  } catch (e) {
    if (signal?.aborted) throw e;
    throw new ChannelRequestError(timeout.aborted ? "DAVE took too long to answer. Nothing on your screen was lost; retry when ready." : "Could not reach DAVE. Retry when ready.", 0);
  }
  let result = null as unknown;
  try { result = await response.json(); } catch { result = null; }
  if (!response.ok) {
    if (response.status === 403) csrf = undefined;
    const server = result && typeof result === "object" ? (result as { error?: string; message?: string }) : null;
    throw new ChannelRequestError(errorMessage(response.status, server?.error ?? server?.message), response.status);
  }
  return result as T;
}

export type UploadedDocument = { id: string; name: string; kind: string; pages: number | null; textState: string };

/** Puts a file in DAVE's document store (POST /api/files, the same store Ask meetings and Talk to DAVE use). */
async function upload(file: File, signal?: AbortSignal): Promise<UploadedDocument> {
  const timeout = AbortSignal.timeout(120_000);
  let response: Response;
  try {
    response = await fetch("/api/files", { method: "POST", mode: "same-origin", credentials: "same-origin", cache: "no-store", body: file,
      headers: { "x-dave-csrf": await token(), "content-type": "application/octet-stream", "x-dave-filename": encodeURIComponent(file.name || "file") },
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
  } catch (e) {
    if (signal?.aborted) throw e;
    throw new ChannelRequestError(timeout.aborted ? "The upload took too long. Try again." : "Could not reach DAVE. Try again.", 0);
  }
  if (response.status === 415) throw new ChannelRequestError("DAVE reads PDF, Word (.docx), text, Markdown, CSV, HTML, RTF and images.", 415);
  if (response.status === 413) throw new ChannelRequestError("That file is too large (25 MB at most).", 413);
  if (!response.ok) {
    if (response.status === 403) csrf = undefined;
    throw new ChannelRequestError(errorMessage(response.status, null), response.status);
  }
  return (await response.json() as { document: UploadedDocument }).document;
}

const enc = encodeURIComponent;
const ch = (id: string) => `/api/channels/${enc(id)}`;

export type NewChannel = { name: string; client?: string | null; kind?: Channel["kind"]; purpose?: string | null; group?: string | null };
export type ChannelPatch = Partial<Pick<Channel, "name" | "client" | "kind" | "purpose" | "group" | "pinned" | "state">>;
export type FactPatch = Partial<Pick<Fact, "text" | "status" | "statusReason" | "party" | "private" | "dueAt">>;
export type SourcePatch = { role?: SourceRole; roleNote?: string | null; label?: string; retry?: boolean };
export type NewReminder = { kind: Reminder["kind"]; text: string; factId?: string | null; dueAt?: string | null; untilText?: string | null; unlessText?: string | null };
export type OutcomeInput = {
  phaseId?: string | null; label?: string | null; promise: string; basis: OutcomeBasis; demonstration?: string | null;
  dependencies?: { text: string; party: Party }[]; reviewer?: string | null; reviewWindow?: string | null;
};
export type OutcomePatch = Partial<OutcomeInput> & { status?: "current" | "superseded" | "removed" };
export type EvidenceInput = {
  outcomeId?: string | null; kind: EvidenceKind; summary: string; result: EvidenceResult; observedAt?: string | null;
  version?: string | null; environment?: string | null; appliesToAgreed?: boolean | null; mismatchWhy?: string | null;
};
export type DecisionInput = { outcomeId?: string | null; phaseId?: string | null; kind: DecisionKind; by?: string | null; at?: string | null; conditions?: string | null; basis: "documented" | "owner_account" };
export type Acceptance = { phases: AcceptanceView[] };
export type TermInput = Partial<Term> & Pick<Term, "kind" | "text" | "basis">;
export type EventInput = Partial<CommercialEvent> & Pick<CommercialEvent, "kind" | "basis">;

export const channelsApi = {
  // ---- Portfolio ----
  /** `archived` asks for archived channels too (see the report: the contract only counts them). */
  home: (signal?: AbortSignal, options: { archived?: boolean } = {}) => call<PortfolioHome>("GET", options.archived ? "/api/channels?archived=1" : "/api/channels", undefined, signal),
  create: (input: NewChannel) => call<ChannelDetail>("POST", "/api/channels", input),
  order: (ids: string[]) => call<PortfolioHome>("POST", "/api/channels/order", { ids }),
  catalog: (q: string, signal?: AbortSignal) => call<Catalog>("GET", `/api/channels/catalog?q=${enc(q)}`, undefined, signal),
  briefing: (request: BriefingRequest, signal?: AbortSignal) => call<BriefingResponse>("POST", "/api/channels/briefing", request, signal, 90_000),
  /** Talk with no channel selected: DAVE names the channel only when it is unambiguous, otherwise asks. */
  talk: (request: TalkRequest & { channelId?: string | null }) => call<TalkResponse>("POST", "/api/talk", request, undefined, 120_000),
  assign: (entryId: string, channelId: string) => call<TalkResponse>("POST", `/api/talk/${enc(entryId)}/assign`, { channelId }, undefined, 120_000),
  history: (q: string, signal?: AbortSignal) => call<{ hits: HistoryHit[] }>("GET", `/api/history/search?q=${enc(q)}`, undefined, signal),

  // ---- One channel ----
  get: (id: string, signal?: AbortSignal, all = false) => call<ChannelDetail>("GET", `${ch(id)}${all ? "?all=1" : ""}`, undefined, signal),
  patch: (id: string, patch: ChannelPatch) => call<ChannelDetail>("PATCH", ch(id), patch),
  pausePreview: (id: string, signal?: AbortSignal) => call<{ obligations: Line[]; reminders: Reminder[] }>("GET", `${ch(id)}/pause-preview`, undefined, signal),
  viewed: (id: string) => call<{ ok: true }>("POST", `${ch(id)}/viewed`, {}),
  addSources: (id: string, items: AddSourceInput[]) => call<ChannelDetail>("POST", `${ch(id)}/sources`, { items }, undefined, 60_000),
  patchSource: (id: string, sourceId: string, patch: SourcePatch) => call<ChannelDetail>("PATCH", `${ch(id)}/sources/${enc(sourceId)}`, patch),
  sourceImpact: (id: string, sourceId: string, signal?: AbortSignal) => call<{ claims: Line[] }>("GET", `${ch(id)}/sources/${enc(sourceId)}/impact`, undefined, signal),
  removeSource: (id: string, sourceId: string) => call<ChannelDetail>("POST", `${ch(id)}/sources/${enc(sourceId)}/remove`, {}),
  moveSource: (id: string, sourceId: string, channelId: string) => call<ChannelDetail>("POST", `${ch(id)}/sources/${enc(sourceId)}/move`, { channelId }),
  review: (id: string) => call<ChannelDetail>("POST", `${ch(id)}/review`, {}, undefined, 180_000),
  talkTo: (id: string, request: TalkRequest) => call<TalkResponse>("POST", `${ch(id)}/talk`, request, undefined, 120_000),
  ask: (id: string, question: string, signal?: AbortSignal) => call<AskResponse>("POST", `${ch(id)}/ask`, { question }, signal, 90_000),
  patchFact: (id: string, factId: string, patch: FactPatch) => call<ChannelDetail>("PATCH", `${ch(id)}/facts/${enc(factId)}`, patch),
  undo: (id: string, changeId: string) => call<ChannelDetail>("POST", `${ch(id)}/changes/${enc(changeId)}/undo`, {}),
  addPhase: (id: string, phase: { name: string; stage: Stage; status?: PhaseStatus }) => call<ChannelDetail>("POST", `${ch(id)}/phases`, phase),
  patchPhase: (id: string, phaseId: string, patch: { name?: string; stage?: Stage; status?: PhaseStatus; position?: number }) => call<ChannelDetail>("PATCH", `${ch(id)}/phases/${enc(phaseId)}`, patch),
  addReminder: (id: string, reminder: NewReminder) => call<ChannelDetail>("POST", `${ch(id)}/reminders`, reminder),
  setReminder: (id: string, reminderId: string, state: Reminder["state"]) => call<ChannelDetail>("PATCH", `${ch(id)}/reminders/${enc(reminderId)}`, { state }),
  legacy: (id: string, signal?: AbortSignal) => call<LegacyPreview>("GET", `${ch(id)}/legacy`, undefined, signal),
  importLegacy: (id: string, keys: string[]) => call<ChannelDetail>("POST", `${ch(id)}/legacy/import`, { keys }),

  // ---- Acceptance ----
  acceptance: (id: string, signal?: AbortSignal) => call<Acceptance>("GET", `${ch(id)}/acceptance`, undefined, signal),
  extractAcceptance: (id: string, input: { documentIds?: string[]; phaseId?: string | null }) => call<Acceptance & { notes: string[] }>("POST", `${ch(id)}/acceptance/extract`, input, undefined, 180_000),
  addOutcome: (id: string, input: OutcomeInput) => call<Acceptance>("POST", `${ch(id)}/outcomes`, input),
  patchOutcome: (id: string, outcomeId: string, patch: OutcomePatch) => call<Acceptance>("PATCH", `${ch(id)}/outcomes/${enc(outcomeId)}`, patch),
  addEvidence: (id: string, input: EvidenceInput) => call<Acceptance>("POST", `${ch(id)}/evidence`, input),
  supersedeEvidence: (id: string, evidenceId: string) => call<Acceptance>("POST", `${ch(id)}/evidence/${enc(evidenceId)}/supersede`, {}),
  addDecision: (id: string, input: DecisionInput) => call<Acceptance>("POST", `${ch(id)}/decisions`, input),
  undoDecision: (id: string, decisionId: string) => call<Acceptance>("POST", `${ch(id)}/decisions/${enc(decisionId)}/undo`, {}),
  reviewPackage: (id: string, input: { phaseId?: string | null; variant: ReviewPackage["variant"] }) => call<ReviewPackage>("POST", `${ch(id)}/review-package`, input, undefined, 120_000),

  // ---- Feedback, goals and PRDs ----
  consolidate: (id: string, input: ConsolidateRequest) => call<ConsolidateResponse>("POST", `${ch(id)}/feedback/consolidate`, input, undefined, 180_000),
  feedback: (id: string, signal?: AbortSignal) => call<{ items: FeedbackItem[] }>("GET", `${ch(id)}/feedback`, undefined, signal),
  briefs: (id: string, signal?: AbortSignal, all = false) => call<{ briefs: Brief[] }>("GET", `${ch(id)}/briefs${all ? "?all=1" : ""}`, undefined, signal),
  draftBrief: (id: string, input: { title?: string | null; instruction: string; phaseId?: string | null }) => call<Brief>("POST", `${ch(id)}/briefs`, input, undefined, 180_000),
  patchBrief: (id: string, briefId: string, patch: { status?: BriefStatus; title?: string; goal?: string; prd?: string }) => call<Brief>("PATCH", `${ch(id)}/briefs/${enc(briefId)}`, patch),
  reviseBrief: (id: string, briefId: string, instruction: string) => call<Brief>("POST", `${ch(id)}/briefs/${enc(briefId)}/revise`, { instruction }, undefined, 180_000),

  // ---- Commercials (private) ----
  commercials: (id: string, signal?: AbortSignal) => call<CommercialView>("GET", `${ch(id)}/commercials`, undefined, signal),
  addTerm: (id: string, input: TermInput) => call<CommercialView>("POST", `${ch(id)}/commercials/terms`, input),
  patchTerm: (id: string, termId: string, patch: Partial<Term>) => call<CommercialView>("PATCH", `${ch(id)}/commercials/terms/${enc(termId)}`, patch),
  addEvent: (id: string, input: EventInput) => call<CommercialView>("POST", `${ch(id)}/commercials/events`, input),
  extractCommercials: (id: string, input: { documentIds?: string[] }) => call<CommercialView>("POST", `${ch(id)}/commercials/extract`, input, undefined, 180_000),

  upload,
};
