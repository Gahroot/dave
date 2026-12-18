import { afterEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import type { FastifyInstance } from "fastify";
import { buildServer } from "../src/server/index.ts";
import { sourcePaths } from "../src/shared/paths.ts";
import { memoryKeyStore } from "../src/meetings/credentials.ts";
import { tempDir } from "./helpers.ts";

const apps: FastifyInstance[] = []; const homes: string[] = [];
afterEach(async () => { for (const a of apps.splice(0)) await a.close(); for (const d of homes.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });

async function fixture() {
  const home = tempDir("intel-routes-"); homes.push(home);
  const app = await buildServer(sourcePaths(home, home), { meetings: { keyStore: memoryKeyStore(), fetch: (async () => Response.json({ items: [], next_cursor: null })) as typeof fetch, openAIConnected: () => false, inference: async () => "{}" } });
  apps.push(app);
  const headers = { host: "localhost:4317", origin: "http://localhost:4317" };
  const token = (await app.inject({ url: "/api/security/csrf", headers })).json().token as string;
  const send = (method: "POST" | "PUT" | "PATCH", url: string, payload: object) => app.inject({ method, url, headers: { ...headers, "x-dave-csrf": token }, payload });
  return { app, home, headers, get: (url: string) => app.inject({ url, headers }), send };
}
const ID = "0123456789abcdef";

describe("intel routes (retired plan; history stays readable)", () => {
  it("guards origin and CSRF", async () => {
    const f = await fixture();
    expect((await f.app.inject({ url: "/api/intel/projects/p1" })).statusCode).toBe(403);
    expect((await f.app.inject({ method: "POST", url: `/api/intel/notes/${ID}/delete`, headers: f.headers, payload: {} })).statusCode).toBe(403);
  });

  it("keeps the read-only project history and 404s unknown things", async () => {
    const f = await fixture();
    const raw = new DatabaseSync(`${f.home}/pcc.db`);
    raw.exec("INSERT INTO projects VALUES('p1','/w/acme','Acme','2026-01-01','2026-01-01')");
    raw.close();
    expect((await f.get("/api/intel/projects/nope")).statusCode).toBe(404);
    expect((await f.get("/api/intel/projects/bad id")).statusCode).toBe(400);
    const p1 = await f.get("/api/intel/projects/p1");
    expect(p1.statusCode).toBe(200);
    expect(p1.json()).toMatchObject({ projectId: "p1", items: [], proposals: [] });
    expect((await f.get(`/api/intel/objectives/${ID}/brief`)).statusCode).toBe(404);
  });

  it("retires every route that maintained the old plan", async () => {
    const f = await fixture();
    const raw = new DatabaseSync(`${f.home}/pcc.db`);
    raw.exec("INSERT INTO projects VALUES('p1','/w/acme','Acme','2026-01-01','2026-01-01')");
    raw.close();
    expect((await f.get("/api/intel/focus")).statusCode).toBe(404);
    const retired: ["POST" | "PUT" | "PATCH", string, object][] = [
      ["POST", "/api/intel/reconcile", {}],
      ["PUT", "/api/intel/projects/p1/outcome", { desiredOutcome: "x", acceptanceCriteria: [] }],
      ["PUT", "/api/intel/projects/p1/schedule", { targetDate: null }],
      ["POST", "/api/intel/projects/p1/steps", { step: "demo", reached: true }],
      ["POST", "/api/intel/projects/p1/demo", {}],
      ["POST", "/api/intel/projects/p1/tasks/sent", { itemIds: [ID], sent: true }],
      ["POST", "/api/intel/projects/p1/finish-line", { items: [{ title: "x" }] }],
      ["POST", "/api/intel/projects/p1/items", { kind: "commitment", title: "x" }],
      ["PATCH", `/api/intel/items/${ID}`, { locked: true }],
      ["POST", `/api/intel/items/${ID}/verify`, {}],
      ["POST", `/api/intel/items/${ID}/reopen`, {}],
      ["POST", `/api/intel/proposals/${ID}/accept`, {}],
      ["POST", `/api/intel/proposals/${ID}/reject`, {}],
      ["PUT", "/api/intel/projects/p1/direction", { priority: 1 }],
      ["POST", "/api/intel/projects/p1/notes", { text: "x" }],
      ["POST", "/api/intel/projects/p1/brief", { revision: ID, op: "verify" }],
    ];
    for (const [method, url, payload] of retired) expect([method, url, (await f.send(method, url, payload)).statusCode]).toEqual([method, url, 404]);
    const db = new DatabaseSync(`${f.home}/pcc.db`);
    try {
      for (const table of ["intel_outcomes", "intel_items", "intel_proposals", "intel_objectives", "project_direction", "direction_notes"]) {
        expect([table, (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n]).toEqual([table, 0]);
      }
    } finally { db.close(); }
  });

  it("still lets the owner forget a remembered note", async () => {
    const f = await fixture();
    const raw = new DatabaseSync(`${f.home}/pcc.db`);
    raw.exec("INSERT INTO projects VALUES('p1','/w/acme','Acme','2026-01-01','2026-01-01')");
    raw.close();
    expect((await f.send("POST", "/api/intel/notes/zz/delete", {})).statusCode).toBe(400);
    expect((await f.send("POST", `/api/intel/notes/${ID}/delete`, {})).statusCode).toBe(404);
    expect((await f.send("POST", `/api/intel/notes/${ID}/delete`, { x: 1 })).statusCode).toBe(400);
  });
});
