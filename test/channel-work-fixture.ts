import Fastify, { type FastifyInstance } from "fastify";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openDb, type Db } from "../src/db/index.ts";
import { channelModel } from "../src/channels/model.ts";
import type { ChannelServices } from "../src/channels/services.ts";
import type { DocumentService } from "../src/documents/types.ts";
import type { MeetingDetail } from "../src/meetings/types.ts";
import type { InferenceRequest } from "../src/providers/openai.ts";
import { registerChannelWorkRoutes } from "../src/server/channel-work-routes.ts";
import { CSRF_HEADER, CSRF_PATH, localBrowserOrigins, registerRequestGuard } from "../src/server/request-guard.ts";

/** Shared fixture for test/channel-work-*.test.ts: temp db, fake model, fake documents and meetings. Never touches the network. */
export const CH = "ch-00000000000000000000000a";
export const OTHER = "ch-00000000000000000000000b";
export const P1 = "cp-000000000000000000000001";
export const P2 = "cp-000000000000000000000002";
export const NOW = new Date("2026-12-18T10:00:00.000Z");
const origin = "http://127.0.0.1:4317", host = "127.0.0.1:4317";

export type Fixture = {
  app: FastifyInstance; db: Db; services: ChannelServices; home: string;
  docs: Map<string, string>; meetings: Map<string, MeetingDetail>;
  /** Replies the fake model returns, by operation id; a function sees the request. */
  replies: Map<string, (req: InferenceRequest) => unknown>;
  calls: InferenceRequest[];
  setConnected(v: boolean): void;
  get(url: string): Promise<{ status: number; json: any }>;
  post(url: string, payload?: unknown): Promise<{ status: number; json: any }>;
  patch(url: string, payload?: unknown): Promise<{ status: number; json: any }>;
  close(): Promise<void>;
};

export async function fixture(): Promise<Fixture> {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "dave-channel-work-"));
  const db = openDb(home);
  const at = NOW.toISOString();
  db.prepare("INSERT INTO channels (id, name, client, created_at, updated_at) VALUES (?,?,?,?,?)").run(CH, "Northline", "Northline Advisors", at, at);
  db.prepare("INSERT INTO channels (id, name, client, created_at, updated_at) VALUES (?,?,?,?,?)").run(OTHER, "Fieldstone", "Fieldstone Services", at, at);
  db.prepare("INSERT INTO channel_phases (id, channel_id, name, stage, position, created_at, updated_at) VALUES (?,?,?,?,?,?,?)").run(P1, CH, "Phase 1", "acceptance", 0, at, at);
  db.prepare("INSERT INTO channel_phases (id, channel_id, name, stage, status, position, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)").run(P2, CH, "Phase 2", "scoping", "exploratory", 1, at, at);
  const docs = new Map<string, string>();
  const meetings = new Map<string, MeetingDetail>();
  const replies = new Map<string, (req: InferenceRequest) => unknown>();
  const calls: InferenceRequest[] = [];
  let connected = true;
  const documents = {
    read: (id: string, opts?: { offset?: number }) => {
      const text = docs.get(id); if (text === undefined) return null;
      const offset = opts?.offset ?? 0;
      return { document: { id } as never, text: text.slice(offset, offset + 1000), page: null, pages: null, offset, nextOffset: offset + 1000 < text.length ? offset + 1000 : null };
    },
    get: (id: string) => (docs.has(id) ? { id, name: id } : null),
  } as unknown as DocumentService;
  const services: ChannelServices = {
    db, now: () => NOW, documents, catalog: () => null,
    model: channelModel({
      connected: () => connected, model: () => "gpt-6-astra",
      inference: async (req) => {
        calls.push(req);
        const handler = replies.get(req.operationId ?? "");
        if (!handler) throw new Error(`No fake reply for ${req.operationId}`);
        return JSON.stringify(handler(req));
      },
    }),
    meetings: {
      list: () => [], detail: (id) => meetings.get(id) ?? null,
      items: (f) => (f.recordingId ? meetings.get(f.recordingId)?.items ?? [] : []), transcript: () => null,
    },
    workEvidence: () => [],
  };
  const app = Fastify();
  registerRequestGuard(app, localBrowserOrigins(4317));
  registerChannelWorkRoutes(app, services);
  const csrf = (await app.inject({ url: CSRF_PATH, headers: { host, origin } })).json().token as string;
  const send = async (method: "GET" | "POST" | "PATCH", url: string, payload?: unknown) => {
    const res = await app.inject({ method, url, headers: { host, origin, [CSRF_HEADER]: csrf, ...(method === "GET" ? {} : { "content-type": "application/json" }) }, ...(method === "GET" ? {} : { payload: JSON.stringify(payload ?? {}) }) });
    return { status: res.statusCode, json: res.body ? JSON.parse(res.body) : null };
  };
  return {
    app, db, services, home, docs, meetings, replies, calls,
    setConnected: (v) => { connected = v; },
    get: (url) => send("GET", url), post: (url, p) => send("POST", url, p), patch: (url, p) => send("PATCH", url, p),
    close: async () => { await app.close(); db.close(); fs.rmSync(home, { recursive: true, force: true }); },
  };
}

export function addSource(db: Db, id: string, kind: string, ref: string, label: string, role = "primary", state = "readable", channelId = CH): void {
  db.prepare("INSERT INTO channel_sources (id, channel_id, kind, ref, label, role, state, added_at) VALUES (?,?,?,?,?,?,?,?)").run(id, channelId, kind, ref, label, role, state, NOW.toISOString());
}
export const changeCount = (db: Db) => (db.prepare("SELECT COUNT(*) AS n FROM channel_changes").get() as { n: number }).n;
