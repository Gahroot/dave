import { afterEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { FastifyInstance } from "fastify";
import { buildServer } from "../src/server/index.ts";
import { sourcePaths } from "../src/shared/paths.ts";
import { memoryKeyStore } from "../src/meetings/credentials.ts";
import { tempDir } from "./helpers.ts";

/**
 * The meeting routes as Pew (phone/voice) calls them: a non-browser client with
 * the exact Origin and a CSRF token, no Fetch Metadata, no UI. Fake Fathom, no model.
 */
const PROMISE = "mi-aaaaaaaaaaaaaaaaaaaaaaaa";
const LOOKS_DONE = "mi-bbbbbbbbbbbbbbbbbbbbbbbb";
const QUOTE = "I'll send the API docs by Friday, promise";
const NOTE_QUOTE = 'Sounds done in "Acme weekly". Jane: "we got the docs, thanks"';

const apps: FastifyInstance[] = [];
const roots: string[] = [];
afterEach(async () => {
  for (const app of apps.splice(0)) await app.close();
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

async function pewClient() {
  const root = tempDir("pew-meetings-"); roots.push(root);
  const paths = sourcePaths(path.join(root, "home"), path.join(root, "app"));
  const fathomCalls: string[] = [];
  const fakeFetch = (async (input: string | URL | Request) => {
    fathomCalls.push(String(input));
    return Response.json({ limit: null, next_cursor: null, items: [] });
  }) as typeof globalThis.fetch;
  const app = await buildServer(paths, { meetings: { keyStore: memoryKeyStore(), fetch: fakeFetch, now: () => new Date("2026-12-01T12:00:00Z"), openAIConnected: () => false } });
  apps.push(app);
  const seed = new DatabaseSync(path.join(paths.appHome, "pcc.db"));
  const at = "2026-11-30T10:00:00.000Z";
  seed.prepare(`INSERT INTO meetings(recording_id, title, created_at, started_at, status, first_seen_at, updated_at)
    VALUES ('100', 'Acme weekly', ?, ?, 'analyzed', ?, ?)`).run(at, at, at, at);
  const insert = seed.prepare(`INSERT INTO meeting_items(id, recording_id, kind, text, quote, at_seconds, speaker, speaker_role, status, status_source, status_note, suggested_status, strength, strength_source, created_at, updated_at)
    VALUES (?, '100', 'commitment', ?, ?, 30, 'Dave', 'me', ?, ?, ?, ?, 'firm', 'model', ?, ?)`);
  insert.run(PROMISE, "Send the API docs", QUOTE, "open", "model", null, null, at, at);
  insert.run(LOOKS_DONE, "Share the export fix", "I'll share the export fix", "looks_done", "meeting", NOTE_QUOTE, "done", at, at);
  seed.close();

  // Exactly what Pew sends: Host and Origin of DAVE's loopback origin, no Sec-Fetch-* headers.
  const headers = { host: "127.0.0.1:4317", origin: "http://127.0.0.1:4317" };
  const csrf = await app.inject({ url: "/api/security/csrf", headers });
  const token = csrf.json().token as string;
  return {
    app, headers, token, fathomCalls,
    get: (url: string) => app.inject({ url, headers }),
    post: (url: string, payload: object) => app.inject({ method: "POST", url, headers: { ...headers, "x-dave-csrf": token, "content-type": "application/json" }, payload: JSON.stringify(payload) }),
  };
}

describe("meeting routes Pew calls", () => {
  it("need the exact Origin on reads and CSRF on writes", async () => {
    const pew = await pewClient();
    expect(pew.token).toMatch(/^[a-f0-9]{64}$/);
    expect((await pew.app.inject({ url: "/api/meetings/items", headers: { host: "127.0.0.1:4317" } })).statusCode).toBe(403);
    expect((await pew.app.inject({ url: "/api/meetings/items", headers: { host: "127.0.0.1:4317", origin: "http://localhost:4317" } })).statusCode).toBe(403);
    const noToken = await pew.app.inject({ method: "POST", url: `/api/meetings/items/${PROMISE}/status`, headers: pew.headers, payload: { action: "done" } });
    expect(noToken.statusCode).toBe(403);
    expect((await pew.get("/api/meetings/items")).statusCode).toBe(200);
  });

  it("GET /api/meetings/items?caller=pew lists promises and asks without quotes", async () => {
    const pew = await pewClient();
    const app = (await pew.get("/api/meetings/items")).json();
    expect(app.promises.map((i: { quote: string }) => i.quote)).toContain(QUOTE);
    const res = await pew.get("/api/meetings/items?caller=pew");
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(Object.keys(body).sort()).toEqual(["asks", "promises"]);
    expect(body.promises.map((i: { id: string }) => i.id).sort()).toEqual([PROMISE, LOOKS_DONE]);
    expect(body.promises.find((i: { id: string }) => i.id === LOOKS_DONE)).toMatchObject({ status: "looks_done", suggestedStatus: "done", statusSource: "meeting", strength: "firm" });
    for (const item of body.promises) {
      expect(item).not.toHaveProperty("quote");
      expect(item).not.toHaveProperty("statusNote");
    }
    expect(res.body).not.toContain("we got the docs");
    expect(res.body).not.toContain("promise\"");
    expect((await pew.get("/api/meetings/items?caller=voice")).statusCode).toBe(400);
  });

  it("strength and status change only on Pew's explicit request, and answer without quotes", async () => {
    const pew = await pewClient();
    const idea = await pew.post(`/api/meetings/items/${PROMISE}/strength?caller=pew`, { strength: "tentative" });
    expect(idea.statusCode).toBe(200);
    expect(idea.json()).toMatchObject({ id: PROMISE, strength: "tentative", strengthSource: "user", status: "open" });
    expect(idea.json()).not.toHaveProperty("quote");
    expect((await pew.post(`/api/meetings/items/${PROMISE}/strength?caller=pew`, { strength: "firm" })).json()).toMatchObject({ strength: "firm", strengthSource: "user" });
    expect((await pew.post(`/api/meetings/items/${PROMISE}/strength`, { strength: "maybe" })).statusCode).toBe(400);

    // "Looks done?" is only a suggestion until the operator answers it.
    expect((await pew.post(`/api/meetings/items/${PROMISE}/status?caller=pew`, { action: "confirm" })).statusCode).toBe(409);
    const notYet = await pew.post(`/api/meetings/items/${LOOKS_DONE}/status?caller=pew`, { action: "not_yet" });
    expect(notYet.json()).toMatchObject({ status: "open", statusSource: "user", suggestedStatus: null });
    expect(notYet.json()).not.toHaveProperty("statusNote");
    const done = await pew.post(`/api/meetings/items/${PROMISE}/status?caller=pew`, { action: "done" });
    expect(done.json()).toMatchObject({ id: PROMISE, status: "done", statusSource: "user" });
    expect((await pew.post(`/api/meetings/items/${PROMISE}/status`, { action: "close" })).statusCode).toBe(400);
    expect((await pew.post(`/api/meetings/items/${PROMISE}/status?caller=x`, { action: "open" })).statusCode).toBe(400);
    expect((await pew.post(`/api/meetings/items/${PROMISE}/status`, { action: "open" })).json()).toMatchObject({ status: "open" });
  });

  it("POST /api/meetings/sync starts a sync (202) and never closes anything by itself", async () => {
    const pew = await pewClient();
    expect((await pew.post("/api/meetings/sync", {})).statusCode).toBe(409);
    expect((await pew.post("/api/meetings/sync", { now: true })).statusCode).toBe(400);
    await pew.post("/api/meetings/key", { key: "fathom-test-key-0123456789" });
    await pew.post("/api/meetings/settings", { fathomEmail: "dave@studio.dev" });
    const started = await pew.post("/api/meetings/sync", {});
    expect(started.statusCode).toBe(202);
    expect(started.json()).toHaveProperty("sync");
    expect(started.body).not.toContain("fathom-test-key");
    for (let i = 0; i < 100 && (await pew.get("/api/meetings/status")).json().sync.running; i++) await new Promise((r) => setTimeout(r, 5));
    expect(pew.fathomCalls.length).toBeGreaterThan(0);
    const items = (await pew.get("/api/meetings/items?caller=pew")).json().promises as { id: string; status: string }[];
    expect(Object.fromEntries(items.map((i) => [i.id, i.status]))).toEqual({ [PROMISE]: "open", [LOOKS_DONE]: "looks_done" });
  });
});
