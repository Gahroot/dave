import { afterEach, expect, it } from "vitest";
import fs from "node:fs";
import type { FastifyInstance } from "fastify";
import { buildServer } from "../src/server/index.ts";
import { sourcePaths } from "../src/shared/paths.ts";
import { memoryKeyStore } from "../src/meetings/credentials.ts";
import { openDb } from "../src/db/index.ts";
import { meetingStore } from "../src/meetings/store.ts";
import { transcriptBytes, transcriptHash } from "../src/meetings/transcript.ts";
import type { InferenceRequest } from "../src/providers/openai.ts";
import { meetingFixture } from "./meeting-fixtures.ts";
import { tempDir } from "./helpers.ts";

const T0 = "2026-09-30T12:00:00.000Z";
const apps: FastifyInstance[] = [];
const homes: string[] = [];
afterEach(async () => {
  for (const app of apps.splice(0)) await app.close();
  for (const home of homes.splice(0)) fs.rmSync(home, { recursive: true, force: true });
});

it("serves Ask meetings behind the request guard and streams a grounded answer as NDJSON", async () => {
  const home = tempDir("ask-routes-"); homes.push(home);
  // Seed one meeting with a transcript before the server opens the database.
  const seedDb = openDb(home);
  const store = meetingStore(seedDb);
  const entries = [{ speaker: "Jane", email: null, timestamp: "00:01:40", text: "The launch date moved to June because legal review slipped." }];
  store.upsertMeeting(meetingFixture("555", { title: "Launch sync" }), T0);
  store.saveTranscript("555", entries, { hash: transcriptHash(entries), bytes: transcriptBytes(entries), status: "imported", skipReason: null }, T0);
  seedDb.close();
  const prompts: InferenceRequest[] = [];
  const app = await buildServer(sourcePaths(home, home), {
    meetings: { keyStore: memoryKeyStore(), fetch: (async () => Response.json({ items: [] })) as typeof fetch, now: () => new Date(T0), openAIConnected: () => false },
    ask: {
      openAIConnected: () => true, now: () => new Date(T0),
      inference: async (req) => { prompts.push(req); req.onText?.("Moved to June "); req.onText?.("[E1]."); return "Moved to June [E1]."; },
    },
  });
  apps.push(app);
  const headers = { host: "localhost:4317", origin: "http://localhost:4317" };
  expect((await app.inject({ url: "/api/ask/threads" })).statusCode).toBe(403);
  expect((await app.inject({ method: "POST", url: "/api/ask/threads", headers, payload: {} })).statusCode).toBe(403);
  const token = (await app.inject({ url: "/api/security/csrf", headers })).json().token as string;
  const post = (url: string, payload: object) => app.inject({ method: "POST", url, headers: { ...headers, "x-dave-csrf": token }, payload });

  expect((await app.inject({ url: "/api/ask/status", headers })).json()).toMatchObject({ meetings: 1, openAIConnected: true });
  const thread = (await post("/api/ask/threads", { filter: { participants: ["Jane Client"] } })).json();
  expect(thread.id).toMatch(/^at-[0-9a-f]{24}$/);
  expect((await post(`/api/ask/threads/${thread.id}/messages`, { text: "" })).statusCode).toBe(400);
  expect((await post(`/api/ask/threads/${thread.id}/messages`, { text: "x", extra: 1 })).statusCode).toBe(400);

  const res = await post(`/api/ask/threads/${thread.id}/messages`, { text: "When is the launch?" });
  expect(res.statusCode).toBe(200);
  expect(res.headers["content-type"]).toContain("application/x-ndjson");
  expect(res.headers["cache-control"]).toBe("no-store");
  const events = res.body.trim().split("\n").map((l) => JSON.parse(l));
  expect(events.map((e) => e.type)).toEqual(["start", "delta", "delta", "done"]);
  expect(events[0].sources[0]).toMatchObject({ ref: "E1", time: "00:01:40", url: "https://fathom.video/calls/555?timestamp=100" });
  expect(events[3].message).toMatchObject({ id: events[0].assistantId, content: "Moved to June [E1].", coverage: { inScope: 1, cited: 1 } });
  expect(prompts[0]!.user).toContain("legal review slipped");

  const saved = (await app.inject({ url: `/api/ask/threads/${thread.id}`, headers })).json();
  expect(saved.messages).toHaveLength(2);
  expect((await app.inject({ url: "/api/ask/threads/at-000000000000000000000000", headers })).statusCode).toBe(404);
  expect((await post("/api/ask/scope", { filter: { companies: ["acme.com"] } })).json()).toMatchObject({ total: 1, searchable: 1 });
  // Talking to one meeting: find it, then scope by its recording id.
  expect((await app.inject({ url: "/api/ask/meetings?q=launch", headers })).json().meetings.map((m: { recordingId: string }) => m.recordingId)).toEqual(["555"]);
  expect((await app.inject({ url: "/api/ask/meetings?q=launch%20nothing", headers })).json().meetings).toEqual([]);
  expect((await post("/api/ask/scope", { filter: { recordingIds: ["555"] } })).json()).toMatchObject({ total: 1 });
  const finding = (await post("/api/ask/findings", { title: "Launch", messageId: events[3].message.id })).json();
  expect(finding.sources).toHaveLength(1);
  // Exports land in the fixture home's Downloads, never overwrite, and only DAVE's own files can be opened.
  const pdf = await post("/api/ask/export", { kind: "message", id: events[3].message.id, format: "pdf" });
  expect(pdf.statusCode).toBe(200);
  expect(pdf.json()).toMatchObject({ name: "When is the launch.pdf", format: "pdf" });
  expect(fs.readFileSync(pdf.json().path).subarray(0, 5).toString()).toBe("%PDF-");
  expect(pdf.json().path.startsWith(`${home}/Downloads/`)).toBe(true);
  expect((await post("/api/ask/export", { kind: "thread", id: thread.id, format: "docx" })).json()).toMatchObject({ format: "docx" });
  expect((await post("/api/ask/export", { kind: "finding", id: finding.id, format: "md" })).json()).toMatchObject({ name: "Launch.md" });
  expect((await post("/api/ask/export", { kind: "message", id: events[3].message.id, format: "exe" })).statusCode).toBe(400);
  expect((await post("/api/ask/export", { kind: "message", id: events[3].message.id, format: "pdf", path: "/etc" })).statusCode).toBe(400);
  expect((await post("/api/ask/exports/open", { name: "../../etc/hosts" })).statusCode).toBe(404);
  expect((await post(`/api/ask/threads/${thread.id}/delete`, {})).json()).toEqual({ ok: true });
});
