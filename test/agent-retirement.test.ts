import { afterEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { FastifyInstance } from "fastify";
import { openDb } from "../src/db/index.ts";
import { buildServer } from "../src/server/index.ts";
import { sourcePaths } from "../src/shared/paths.ts";
import { memoryKeyStore } from "../src/meetings/credentials.ts";
import { agentStore, RETIRED_REASON } from "../src/agents/store.ts";
import { isAgentDeskPath, parseRpcRequest } from "../src/mobile/protocol.ts";
import { tempDir } from "./helpers.ts";

/** The Agent desk executor is retired: no runtime, no execution routes, history stays readable, leftover runs closed. */
const apps: FastifyInstance[] = []; const homes: string[] = [];
afterEach(async () => { for (const a of apps.splice(0)) await a.close(); for (const d of homes.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });
const AT = "2026-10-01T10:00:00.000Z";
const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;

function seed(home: string): void {
  const db = openDb(home);
  db.prepare("INSERT INTO projects VALUES('p1','/work/acme','Acme',?,?)").run(AT, AT);
  const run = db.prepare(`INSERT INTO agent_runs(id, project_id, request_key, request_json, title, prompt, criteria_json, checks_json, status, branch, next_prompt, created_at, updated_at)
    VALUES (?, 'p1', ?, '{}', ?, 'do it', '["works"]', '[]', ?, ?, '', ?, ?)`);
  for (const [status, n] of [["queued", 1], ["running", 2], ["waiting", 3], ["accepted", 4], ["review", 5]] as const) run.run(id(n), `k${n}`, `Run ${status}`, status, `dave/${n}`, AT, AT);
  db.prepare("INSERT INTO agent_packets(run_id, turn, fingerprint, packet_json, created_at) VALUES (?, 1, 'f', ?, ?)")
    .run(id(4), JSON.stringify({ fingerprint: "f", capturedAt: AT, files: ["a.ts"], diff: "", checks: [] }), AT);
  db.prepare("UPDATE agent_settings SET enabled=1, paused=0 WHERE id=1").run();
  db.close();
}
async function server(home: string) {
  const app = await buildServer(sourcePaths(home, home), { meetings: { keyStore: memoryKeyStore(), fetch: (async () => Response.json({ items: [], next_cursor: null })) as typeof fetch, openAIConnected: () => false, inference: async () => "{}" } });
  apps.push(app);
  const headers = { host: "localhost:4317", origin: "http://localhost:4317" };
  const token = (await app.inject({ url: "/api/security/csrf", headers })).json().token as string;
  return { app, get: (url: string) => app.inject({ url, headers }), post: (url: string, payload: object = {}) => app.inject({ method: "POST", url, headers: { ...headers, "x-dave-csrf": token }, payload }) };
}

describe("Agent desk retirement", () => {
  it("removes the runtime from src (no service, ACP client, process, workspace, lock or supervisor)", () => {
    const dir = fileURLToPath(new URL("../src/agents", import.meta.url));
    expect(fs.readdirSync(dir).sort()).toEqual(["store.ts", "types.ts"]);
    const store = fs.readFileSync(path.join(dir, "store.ts"), "utf8");
    expect(store).not.toMatch(/child_process|spawn|ezcoder acp|setInterval/);
  });

  it("execution routes are gone; history stays readable; leftover runs are closed once", async () => {
    const home = tempDir("dave-retired-"); homes.push(home);
    seed(home);
    const { get, post } = await server(home);
    for (const [url, body] of [["/api/agents/runs", { projectId: "p1", title: "x", prompt: "y" }], ["/api/agents/settings", { enabled: true }], [`/api/agents/runs/${id(5)}/actions`, { action: "accept" }]] as const) {
      expect((await post(url, body)).statusCode).toBe(404);
    }
    expect((await get("/api/agents/delivery/p1/h1")).statusCode).toBe(404);
    const overview = (await get("/api/agents")).json();
    expect(overview.retired).toBe(true);
    expect(overview.settings).toMatchObject({ enabled: false, paused: true });
    const byId = Object.fromEntries(overview.runs.map((r: { id: string; status: string }) => [r.id, r.status]));
    expect(byId).toEqual({ [id(1)]: "stopped", [id(2)]: "stopped", [id(3)]: "stopped", [id(4)]: "accepted", [id(5)]: "review" });
    const detail = (await get(`/api/agents/runs/${id(2)}`)).json();
    expect(detail.run.reason).toBe(RETIRED_REASON);
    expect(detail.events.map((e: { text: string }) => e.text)).toEqual([`stopped: ${RETIRED_REASON}`]);
    expect((await get(`/api/agents/runs/${id(4)}/evidence/1`)).json()).toMatchObject({ files: ["a.ts"] });
  });

  it("closing leftover runs is idempotent across restarts", async () => {
    const home = tempDir("dave-retired-"); homes.push(home);
    seed(home);
    await server(home);
    await apps.splice(0)[0]!.close();
    const db = openDb(home);
    try {
      expect(agentStore(db).retireLeftoverRuns()).toBe(0);
      expect((db.prepare("SELECT COUNT(*) AS n FROM agent_events").get() as { n: number }).n).toBe(3);
    } finally { db.close(); }
  });

  it("the phone gateway may read the history but never write to it", () => {
    const base = { v: 1, t: "req", id: "0123456789abcdef0123456789abcdef", at: 1, device: "phone-0123456789abcdef0123456789abcdef" };
    expect(isAgentDeskPath("/api/agents/runs")).toBe(true);
    expect(isAgentDeskPath("/api/%61gents/runs")).toBe(true);
    expect(isAgentDeskPath("/api/agentsx")).toBe(false);
    expect(parseRpcRequest({ ...base, method: "GET", path: "/api/agents" })).toBeTruthy();
    expect(parseRpcRequest({ ...base, method: "POST", path: "/api/agents/runs", body: {} })).toBeUndefined();
  });
});
