import type { AskCollection, AskFacets, AskFilter, AskFinding, AskLibraryStatus, AskMeetingRef, AskMode, AskPerson, AskScope, AskStreamEvent, AskThread, AskThreadSummary } from "../ask/types.ts";
import { createNdjsonParser } from "./ask-model.ts";

/** Browser client for Ask meetings (/api/ask/*). Same CSRF pattern as triage-api. */
export class AskRequestError extends Error {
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

async function errorOf(response: Response): Promise<AskRequestError> {
  let result = null as { error?: string; message?: string } | null;
  try { result = await response.json() as typeof result; } catch { result = null; }
  if (response.status === 403) csrf = undefined;
  const why = response.status === 404 ? result?.error ?? "Ask meetings is not available on this server yet." : result?.error ?? result?.message ?? "Request failed";
  return new AskRequestError(`${why} (${response.status})`, response.status);
}

async function call<T>(method: "GET" | "POST", url: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  const headers: Record<string, string> = {};
  if (method === "POST") { headers["x-dave-csrf"] = await token(); headers["content-type"] = "application/json"; }
  const timeout = AbortSignal.timeout(30_000);
  let response: Response;
  try {
    response = await fetch(url, { method, mode: "same-origin", credentials: "same-origin", cache: "no-store", headers, body: method === "GET" ? undefined : JSON.stringify(body ?? {}), signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
  } catch (e) {
    if (signal?.aborted) throw e;
    throw new AskRequestError(timeout.aborted ? "The request timed out. Retry when ready." : "Could not reach DAVE. Retry when ready.", 0);
  }
  if (!response.ok) throw await errorOf(response);
  return await response.json() as T;
}

const id = (value: string) => encodeURIComponent(value);

export type AskSendBody = { text: string; mode?: AskMode; filter?: AskFilter; reconcile?: boolean; attachments?: string[] };
export type AskUploaded = { id: string; name: string; kind: string; pages: number | null; textState: string };

/** Puts a file in DAVE's document store (the same one Talk to DAVE uses). The bytes never leave the Mac here. */
async function upload(file: File, signal?: AbortSignal): Promise<AskUploaded> {
  const timeout = AbortSignal.timeout(120_000);
  let response: Response;
  try {
    response = await fetch("/api/files", { method: "POST", mode: "same-origin", credentials: "same-origin", cache: "no-store", body: file,
      headers: { "x-dave-csrf": await token(), "content-type": "application/octet-stream", "x-dave-filename": encodeURIComponent(file.name || "file") },
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
  } catch (e) {
    if (signal?.aborted) throw e;
    throw new AskRequestError(timeout.aborted ? "The upload took too long. Try again." : "Could not reach DAVE. Try again.", 0);
  }
  if (response.status === 415) throw new AskRequestError("DAVE reads PDF, Word (.docx), text, Markdown, CSV, HTML, RTF and images.", 415);
  if (response.status === 413) throw new AskRequestError("That file is too large (25 MB at most).", 413);
  if (!response.ok) throw await errorOf(response);
  return (await response.json() as { document: AskUploaded }).document;
}

/**
 * Streams an answer. Resolves when the stream ends; rejects on network/HTTP failure.
 * The 30 s timeout covers only the wait for response headers; the body may take as long as it needs.
 */
async function stream(threadId: string, body: AskSendBody, onEvent: (event: AskStreamEvent) => void, signal: AbortSignal): Promise<void> {
  const headers = { "x-dave-csrf": await token(), "content-type": "application/json", accept: "application/x-ndjson" };
  const headerTimeout = new AbortController();
  const timer = setTimeout(() => headerTimeout.abort(), 30_000);
  let response: Response;
  try {
    response = await fetch(`/api/ask/threads/${id(threadId)}/messages`, { method: "POST", mode: "same-origin", credentials: "same-origin", cache: "no-store", headers, body: JSON.stringify(body), signal: AbortSignal.any([signal, headerTimeout.signal]) });
  } catch (e) {
    if (signal.aborted) throw e;
    throw new AskRequestError(headerTimeout.signal.aborted ? "DAVE did not start answering in time. Retry when ready." : "Could not reach DAVE. Retry when ready.", 0);
  } finally { clearTimeout(timer); }
  if (!response.ok) throw await errorOf(response);
  if (!response.body) throw new AskRequestError("The answer stream was empty.", response.status);
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const parser = createNdjsonParser(onEvent);
  const stop = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener("abort", stop, { once: true });
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      parser.push(decoder.decode(value, { stream: true }));
    }
    parser.push(decoder.decode());
    parser.flush();
  } finally { signal.removeEventListener("abort", stop); }
}

export type ExportFormat = "pdf" | "docx" | "md";
export type ExportedFile = { name: string; path: string; bytes: number; format: ExportFormat };

export const askApi = {
  exportDocument: (body: { kind: "message" | "finding" | "thread"; id: string; format: ExportFormat; title?: string }) => call<ExportedFile>("POST", "/api/ask/export", body),
  openExport: (name: string, reveal: boolean) => call<{ ok: true }>("POST", "/api/ask/exports/open", { name, reveal }),
  status: (signal?: AbortSignal) => call<AskLibraryStatus>("GET", "/api/ask/status", undefined, signal),
  facets: (signal?: AbortSignal) => call<AskFacets>("GET", "/api/ask/facets", undefined, signal),
  people: (q: string, limit = 8, signal?: AbortSignal) => call<{ people: AskPerson[] }>("GET", `/api/ask/people?${new URLSearchParams({ q: q.slice(0, 100), limit: String(limit) })}`, undefined, signal),
  meetings: (q: string, limit = 20, signal?: AbortSignal) => call<{ meetings: AskMeetingRef[] }>("GET", `/api/ask/meetings?${new URLSearchParams({ q: q.slice(0, 100), limit: String(limit) })}`, undefined, signal),
  scope: (filter: AskFilter, signal?: AbortSignal) => call<AskScope>("POST", "/api/ask/scope", { filter }, signal),
  threads: (signal?: AbortSignal) => call<{ threads: AskThreadSummary[] }>("GET", "/api/ask/threads", undefined, signal),
  createThread: (body: { title?: string; filter?: AskFilter }) => call<AskThread>("POST", "/api/ask/threads", body),
  thread: (threadId: string, signal?: AbortSignal) => call<AskThread>("GET", `/api/ask/threads/${id(threadId)}`, undefined, signal),
  updateThread: (threadId: string, body: { title?: string; filter?: AskFilter; pinned?: boolean }) => call<AskThreadSummary>("POST", `/api/ask/threads/${id(threadId)}`, body),
  deleteThread: (threadId: string) => call<{ ok: true }>("POST", `/api/ask/threads/${id(threadId)}/delete`),
  send: stream,
  upload,
  cancel: (threadId: string) => call<{ ok: true }>("POST", `/api/ask/threads/${id(threadId)}/cancel`),
  collections: (signal?: AbortSignal) => call<{ collections: AskCollection[] }>("GET", "/api/ask/collections", undefined, signal),
  createCollection: (body: { name: string; description?: string; filter?: AskFilter; recordingIds?: string[] }) => call<AskCollection>("POST", "/api/ask/collections", body),
  updateCollection: (collectionId: string, body: { name?: string; description?: string; filter?: AskFilter; recordingIds?: string[] }) => call<AskCollection>("POST", `/api/ask/collections/${id(collectionId)}`, body),
  deleteCollection: (collectionId: string) => call<{ ok: true }>("POST", `/api/ask/collections/${id(collectionId)}/delete`),
  findings: (signal?: AbortSignal) => call<{ findings: AskFinding[] }>("GET", "/api/ask/findings", undefined, signal),
  createFinding: (body: { title: string; body: string; messageId?: string; tags?: string[] }) => call<AskFinding>("POST", "/api/ask/findings", body),
  updateFinding: (findingId: string, body: { title?: string; body?: string; tags?: string[] }) => call<AskFinding>("POST", `/api/ask/findings/${id(findingId)}`, body),
  deleteFinding: (findingId: string) => call<{ ok: true }>("POST", `/api/ask/findings/${id(findingId)}/delete`),
};
