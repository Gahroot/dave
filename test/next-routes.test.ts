import { afterEach, describe, expect, it } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import { localBrowserOrigins, registerRequestGuard } from "../src/server/request-guard.ts";
import { registerNextRoutes } from "../src/server/next-routes.ts";
import { createNextService } from "../src/intel/next.ts";
import { intelHarness } from "./intel-fixture.ts";
import { fakeLedger, fakeMeetings } from "./intel-prepare-fixture.ts";

const apps: FastifyInstance[] = []; const hs: ReturnType<typeof intelHarness>[] = [];
afterEach(async () => { for (const a of apps.splice(0)) await a.close(); for (const h of hs.splice(0)) h.close(); });

async function fixture() {
  const h = intelHarness(); hs.push(h);
  h.intel.putOutcome("p1", { desiredOutcome: "Acme staff book online", acceptanceCriteria: [] });
  h.intel.addFinishLineItems("p1", [{ title: "Online booking form" }]);
  const next = createNextService({ db: h.db, intel: h.intel, meetings: fakeMeetings(), work: { progress: () => [] }, ledger: fakeLedger().ledger, now: () => new Date("2026-10-12T09:00:00.000Z") });
  const app = Fastify();
  registerRequestGuard(app, localBrowserOrigins(4317));
  registerNextRoutes(app, next);
  apps.push(app);
  const headers = { host: "localhost:4317", origin: "http://localhost:4317" };
  const token = (await app.inject({ url: "/api/security/csrf", headers })).json().token as string | undefined;
  const post = (url: string, payload: object, csrf = token) => app.inject({ method: "POST", url, headers: { ...headers, ...(csrf ? { "x-dave-csrf": csrf } : {}) }, payload });
  return { app, h, headers, get: (url: string) => app.inject({ url, headers }), post, token };
}

describe("next routes", () => {
  it("guards origin; prepared next actions and acting on them are retired", async () => {
    const f = await fixture();
    expect((await f.app.inject({ url: "/api/intel/briefing" })).statusCode).toBe(403);
    expect((await f.app.inject({ url: "/api/intel/briefing", headers: { host: "localhost:4317", origin: "http://evil.test" } })).statusCode).toBe(403);
    expect((await f.get("/api/intel/next")).statusCode).toBe(404);
    for (const op of ["copy", "hand_to_ezcoder", "skip"]) expect((await f.post("/api/intel/next/0123456789abcdef/act", { op })).statusCode).toBe(404);
    expect((await f.get("/api/intel/briefing")).statusCode).toBe(200);
  });

  it("briefing validates caller and since; caller writes the cursor", async () => {
    const f = await fixture();
    expect((await f.get("/api/intel/briefing?caller=bogus")).statusCode).toBe(400);
    expect((await f.get("/api/intel/briefing?since=yesterday")).statusCode).toBe(400);
    expect((await f.get("/api/intel/briefing?other=1")).statusCode).toBe(400);
    const none = await f.get("/api/intel/briefing");
    expect(none.statusCode).toBe(200);
    expect(f.h.db.prepare("SELECT COUNT(*) AS n FROM briefing_cursors").get()).toEqual({ n: 0 });
    const pew = (await f.get("/api/intel/briefing?caller=pew")).json();
    expect(pew).toMatchObject({ sinceSource: "default_24h" });
    expect((await f.get("/api/intel/briefing?caller=pew")).json()).toMatchObject({ sinceSource: "last_asked", since: "2026-10-12T09:00:00.000Z" });
    expect((await f.get("/api/intel/briefing?caller=pew&since=2026-10-11T00:00:00Z")).json()).toMatchObject({ sinceSource: "explicit" });
  });
});
