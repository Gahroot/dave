import { afterEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import type { FastifyInstance } from "fastify";
import { buildServer } from "../src/server/index.ts";
import { sourcePaths } from "../src/shared/paths.ts";
import { memoryKeyStore } from "../src/meetings/credentials.ts";
import { createProviderService, type OwnedAuth } from "../src/providers/index.ts";
import { tempDir } from "./helpers.ts";

const apps: FastifyInstance[] = []; const homes: string[] = [];
afterEach(async () => { for (const a of apps.splice(0)) await a.close(); for (const d of homes.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });

function fakeAuth(state: string) {
  return { status: () => ({ provider: "openai", storage: "keychain", state }), restore: vi.fn(), connect: vi.fn(), cancel: vi.fn(), disconnect: vi.fn(), dispose: vi.fn(),
    getCredentials: vi.fn(async () => { throw new Error("no keychain in tests"); }) } as unknown as OwnedAuth;
}
async function fixture(opts: { connected?: boolean; replies?: string[] } = {}) {
  const home = tempDir("channel-routes-"); homes.push(home);
  const replies = [...(opts.replies ?? [])];
  const providers = createProviderService({ authFactory: () => fakeAuth(opts.connected ? "connected" : "disconnected"), inference: async () => replies.shift() ?? "{}" });
  providers.restore("keychain"); // creates the fake auth so status() reports its state; nothing real is read
  const app = await buildServer(sourcePaths(home, home), {
    providers,
    meetings: { keyStore: memoryKeyStore(), fetch: (async () => Response.json({ items: [], next_cursor: null })) as typeof fetch, openAIConnected: () => false, inference: async () => "{}" },
    documents: { extractor: async () => ({ unavailable: true }) },
  });
  apps.push(app);
  const headers = { host: "127.0.0.1:4317", origin: "http://127.0.0.1:4317" };
  const token = (await app.inject({ url: "/api/security/csrf", headers })).json().token as string;
  const send = (method: "POST" | "PATCH", url: string, payload: unknown) => app.inject({ method, url, headers: { ...headers, "x-dave-csrf": token, "content-type": "application/json" }, payload: JSON.stringify(payload) });
  return { app, headers, get: (url: string) => app.inject({ url, headers }), post: (url: string, p: unknown) => send("POST", url, p), patch: (url: string, p: unknown) => send("PATCH", url, p) };
}

describe("channel routes", () => {
  it("guards and validates; create, order, patch, viewed, pause preview, catalog, history", async () => {
    const f = await fixture();
    expect((await f.app.inject({ url: "/api/channels" })).statusCode).toBe(403);
    expect((await f.app.inject({ method: "POST", url: "/api/channels", headers: f.headers, payload: { name: "x" } })).statusCode).toBe(403);
    expect((await f.get("/api/channels")).json()).toMatchObject({ firstRun: true, cards: [], archivedCount: 0 });
    expect((await f.post("/api/channels", {})).statusCode).toBe(400);
    expect((await f.post("/api/channels", { name: "x", extra: 1 })).statusCode).toBe(400);
    expect((await f.post("/api/channels", { name: "x", kind: "weird" })).statusCode).toBe(400);
    const a = (await f.post("/api/channels", { name: "Northline", client: "Northline Advisors" })).json();
    expect(a.channel).toMatchObject({ name: "Northline", state: "active", position: 0 });
    expect(a.understanding.headline).toContain("No action needed from you right now.");
    const b = (await f.post("/api/channels", { name: "Daybook", kind: "internal" })).json();
    const order = (await f.post("/api/channels/order", { ids: [b.channel.id, a.channel.id] })).json();
    expect(order.cards.map((c: { channel: { name: string } }) => c.channel.name)).toEqual(["Daybook", "Northline"]);
    expect((await f.post("/api/channels/order", { ids: ["nope"] })).statusCode).toBe(400);
    expect((await f.post("/api/channels/order", { ids: ["ch-000000000000000000000000"] })).statusCode).toBe(409);
    expect((await f.patch(`/api/channels/${a.channel.id}`, { state: "paused", pinned: true })).json().channel).toMatchObject({ state: "paused", pinned: true });
    expect((await f.patch(`/api/channels/${a.channel.id}`, { pinned: "yes" })).statusCode).toBe(400);
    expect((await f.get("/api/channels/ch-000000000000000000000000")).statusCode).toBe(404);
    expect((await f.get(`/api/channels/${a.channel.id}/pause-preview`)).json()).toEqual({ obligations: [], reminders: [] });
    expect((await f.patch(`/api/channels/${b.channel.id}`, { state: "archived" })).statusCode).toBe(200);
    const live = (await f.get("/api/channels")).json();
    expect(live.cards.map((c: { channel: { name: string } }) => c.channel.name)).toEqual(["Northline"]);
    expect(live.archivedCount).toBe(1);
    expect((await f.get("/api/channels?archived=1")).json().cards.map((c: { channel: { name: string } }) => c.channel.name)).toEqual(["Daybook"]);
    expect((await f.patch(`/api/channels/${b.channel.id}`, { state: "active" })).json().channel.state).toBe("active");
    expect((await f.post(`/api/channels/${a.channel.id}/viewed`, {})).json()).toEqual({ ok: true });
    expect((await f.get("/api/channels/catalog?q=zzz")).json()).toEqual({ projects: [], meetings: [], documents: [], series: [] });
    expect((await f.get("/api/history/search?q=northline")).json()).toEqual({ hits: [] });
    expect((await f.post("/api/channels/briefing", { channelIds: [b.channel.id] })).json().entries).toHaveLength(1);
    expect((await f.post("/api/channels/briefing", { channelIds: "all" })).statusCode).toBe(400);
  });

  it("talk without the model saves a note; unclear channel waits; assign; undo; ask; legacy preview", async () => {
    const f = await fixture();
    const a = (await f.post("/api/channels", { name: "Northline" })).json().channel.id as string;
    const b = (await f.post("/api/channels", { name: "Fieldstone" })).json().channel.id as string;
    const waiting = (await f.post("/api/talk", { text: "let's talk about the export" })).json();
    expect(waiting).toMatchObject({ needsChannel: true, entry: { state: "needs_channel", channelId: null } });
    expect(waiting.candidates).toHaveLength(2);
    const assigned = (await f.post(`/api/talk/${waiting.entry.id}/assign`, { channelId: a })).json();
    expect(assigned).toMatchObject({ needsChannel: false, effect: { interpreted: false } });
    expect(assigned.detail.facts).toHaveLength(1);
    const moved = (await f.post(`/api/talk/${waiting.entry.id}/assign`, { channelId: b })).json();
    expect(moved.effect.reply).toContain("Removed it from Northline");
    expect((await f.get(`/api/channels/${a}`)).json().facts).toEqual([]);
    const inA = (await f.post(`/api/channels/${a}/talk`, { text: "Jen owns the sample", medium: "voice" })).json();
    expect(inA.effect.changeIds).toHaveLength(1);
    expect((await f.post(`/api/channels/${a}/changes/${inA.effect.changeIds[0]}/undo`, {})).statusCode).toBe(200);
    expect((await f.post(`/api/channels/${a}/changes/${inA.effect.changeIds[0]}/undo`, {})).statusCode).toBe(409);
    expect((await f.post(`/api/channels/${a}/talk`, { text: "" })).statusCode).toBe(400);
    const asked = (await f.post(`/api/channels/${a}/ask`, { question: "Catch me up in 20 seconds" })).json();
    expect(asked).toMatchObject({ interpreted: false });
    expect((await f.get(`/api/channels/${a}/legacy`)).json()).toMatchObject({ channelId: a, candidates: [] });
    expect((await f.post(`/api/channels/${a}/legacy/import`, { keys: ["dn:nope"] })).statusCode).toBe(400);
  });

  it("talk with the model applies validated ops through the route", async () => {
    const reply = JSON.stringify({ intent: "update", reply: "Planning around Thursday.", ops: [{ op: "add_fact", kind: "date", subject: "review call", text: "Review call Thursday", party: "client", dueAt: "2026-12-24" }] });
    const f = await fixture({ connected: true, replies: [reply] });
    const a = (await f.post("/api/channels", { name: "Northline" })).json().channel.id as string;
    const r = (await f.post("/api/talk", { text: "Northline: the call moved to Thursday" })).json();
    expect(r).toMatchObject({ needsChannel: false, effect: { interpreted: true, reply: "For Northline: Planning around Thursday." } });
    expect(r.detail.channel.id).toBe(a);
    expect(r.detail.facts.map((x: { text: string }) => x.text)).toEqual(["Review call Thursday"]);
  });
});
