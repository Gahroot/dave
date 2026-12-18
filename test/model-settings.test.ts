import { afterEach, expect, it } from "vitest";
import fs from "node:fs";
import type { FastifyInstance } from "fastify";
import { buildServer } from "../src/server/index.ts";
import { sourcePaths } from "../src/shared/paths.ts";
import { memoryKeyStore } from "../src/meetings/credentials.ts";
import { openDb } from "../src/db/index.ts";
import { meetingStore } from "../src/meetings/store.ts";
import { transcriptBytes, transcriptHash } from "../src/meetings/transcript.ts";
import { createProviderService } from "../src/providers/index.ts";
import { PlanningFailure, type InferenceRequest } from "../src/providers/openai.ts";
import { meetingFixture } from "./meeting-fixtures.ts";
import { tempDir } from "./helpers.ts";

const T0 = "2026-09-30T12:00:00.000Z";
const apps: FastifyInstance[] = [];
const homes: string[] = [];
afterEach(async () => {
  for (const app of apps.splice(0)) await app.close();
  for (const home of homes.splice(0)) fs.rmSync(home, { recursive: true, force: true });
});

it("saves a model per feature behind the request guard and Ask meetings answers with it", async () => {
  const home = tempDir("model-settings-"); homes.push(home);
  const seedDb = openDb(home);
  const store = meetingStore(seedDb);
  const entries = [{ speaker: "Jane", email: null, timestamp: "00:01:40", text: "The launch date moved to June because legal review slipped." }];
  store.upsertMeeting(meetingFixture("555", { title: "Launch sync" }), T0);
  store.saveTranscript("555", entries, { hash: transcriptHash(entries), bytes: transcriptBytes(entries), status: "imported", skipReason: null }, T0);
  seedDb.close();
  const prompts: InferenceRequest[] = [];
  const app = await buildServer(sourcePaths(home, home), {
    meetings: { keyStore: memoryKeyStore(), fetch: (async () => Response.json({ items: [] })) as typeof fetch, now: () => new Date(T0), openAIConnected: () => false },
    ask: { openAIConnected: () => true, now: () => new Date(T0), inference: async (req) => { prompts.push(req); return "June [E1]."; } },
  });
  apps.push(app);
  const headers = { host: "localhost:4317", origin: "http://localhost:4317" };
  expect((await app.inject({ url: "/api/providers/models" })).statusCode).toBe(403);
  const token = (await app.inject({ url: "/api/security/csrf", headers })).json().token as string;
  const post = (url: string, payload: object) => app.inject({ method: "POST", url, headers: { ...headers, "x-dave-csrf": token }, payload });

  expect((await app.inject({ url: "/api/providers/models", headers })).json()).toMatchObject({ choices: { ask: "gpt-6-astra", meetings: "gpt-6-astra" } });
  expect((await post("/api/providers/models", { feature: "ask", model: "gpt-4" })).statusCode).toBe(400);
  expect((await post("/api/providers/models", { feature: "voice", model: "gpt-6-luna" })).statusCode).toBe(400);
  expect((await post("/api/providers/models", { feature: "ask", model: "gpt-6-luna", extra: 1 })).statusCode).toBe(400);
  expect((await post("/api/providers/models", { feature: "ask", model: "gpt-6.1-terra" })).json()).toMatchObject({ choices: { ask: "gpt-6.1-terra", meetings: "gpt-6-astra" } });

  const thread = (await post("/api/ask/threads", {})).json();
  await post(`/api/ask/threads/${thread.id}/messages`, { text: "When is the launch?" });
  expect(prompts[0]!.model).toBe("gpt-6.1-terra");
});

it("lets every offered model through the provider and still refuses others", async () => {
  const seen: string[] = [];
  const providers = createProviderService({ inference: async (req) => { seen.push(req.model); return "ok"; } });
  const base = { operationId: "op", system: "s", user: "u", signal: new AbortController().signal, maxOutputBytes: 1000 };
  for (const model of ["gpt-6-astra", "gpt-6.1-sol", "gpt-6.1-terra", "gpt-6-luna"]) await providers.inference({ ...base, model });
  expect(seen).toEqual(["gpt-6-astra", "gpt-6.1-sol", "gpt-6.1-terra", "gpt-6-luna"]);
  expect(() => providers.inference({ ...base, model: "gpt-4.1" })).toThrow(PlanningFailure);
  expect(providers.status().openai.models).toEqual(["gpt-6-astra", "gpt-6.1-sol", "gpt-6.1-terra", "gpt-6-luna"]);
});
