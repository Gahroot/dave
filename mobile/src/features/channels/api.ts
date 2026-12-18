/**
 * Typed client for the channel routes the phone uses (contract: ../../../../src/channels/types.ts).
 * Every call goes through the sealed transport via `Api` from src/lib/api.ts; paths and bodies are the
 * contract's. Mutations are never retried here: callers disable their control while busy.
 */
import type {
  AcceptanceView, AskResponse, Brief, ChannelDetail, PortfolioHome, TalkRequest, TalkResponse,
} from "../../../../src/channels/types.ts";
import type { DocumentMeta } from "../../../../src/voice/types.ts";
import type { Api } from "../../lib/api";

const enc = encodeURIComponent;

/** GET paths, for `useResource`. */
export const paths = {
  portfolio: "/api/channels",
  channel: (id: string) => `/api/channels/${enc(id)}`,
  acceptance: (id: string) => `/api/channels/${enc(id)}/acceptance`,
  briefs: (id: string) => `/api/channels/${enc(id)}/briefs`,
} as const;

export type AcceptanceResponse = { phases: AcceptanceView[] };
export type BriefsResponse = { briefs: Brief[] };
export type NewChannel = { name: string; client?: string | null; kind?: "client" | "internal"; purpose?: string | null; group?: string | null };

export function createChannel(api: Api, body: NewChannel): Promise<ChannelDetail> {
  return api.post<ChannelDetail>("/api/channels", body);
}

/** "What changed since I last looked" is measured from here; call after the screen has shown the detail. */
export function markViewed(api: Api, id: string): Promise<{ ok: true }> {
  return api.post<{ ok: true }>(`/api/channels/${enc(id)}/viewed`, {});
}

/** Tell DAVE about this channel. Interpretation can take a while, hence the long timeout. */
export function talk(api: Api, id: string, body: TalkRequest): Promise<TalkResponse> {
  return api.post<TalkResponse>(`/api/channels/${enc(id)}/talk`, body, { timeoutMs: 120_000 });
}

/** Questions never write. */
export function ask(api: Api, id: string, question: string): Promise<AskResponse> {
  return api.post<AskResponse>(`/api/channels/${enc(id)}/ask`, { question }, { timeoutMs: 120_000 });
}

export function undoChange(api: Api, id: string, changeId: string): Promise<ChannelDetail> {
  return api.post<ChannelDetail>(`/api/channels/${enc(id)}/changes/${enc(changeId)}/undo`, {});
}

/** Share a photo with the Mac (POST /api/files over the sealed upload). Returns the stored document. */
export async function uploadPhoto(api: Api, file: { name: string; bytes: Uint8Array }): Promise<DocumentMeta> {
  const { document } = await api.upload<{ document: DocumentMeta; duplicate: boolean }>({ name: file.name, bytes: file.bytes, projectId: null }, { timeoutMs: 120_000 });
  return document;
}
