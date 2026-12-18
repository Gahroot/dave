import { describe, expect, it } from "vitest";
import Fastify from "fastify";
import { registerRoutes } from "../src/server/routes.ts";
import { sourcePaths } from "../src/shared/paths.ts";
import { refresh } from "../src/model/refresh.ts";
import { freshRepo, NOW, tempDir } from "./helpers.ts";

async function fixture() {
  const ctx = freshRepo();
  const paths = sourcePaths(tempDir(), ctx.home);
  let now = new Date(NOW);
  let calls = 0;
  let fail = false;
  const app = Fastify();
  const helpers = registerRoutes(app, paths, ctx.repo, { clock: () => now, refresh: async (...args) => {
    calls++;
    if (fail) throw new Error("fixture read failed");
    return refresh(...args);
  } });
  const id = ctx.repo.ensureProject("/synthetic", "Synthetic", NOW.toISOString());
  // A legacy Inbox row: kept in storage, never shown again.
  ctx.repo.reconcileAttention([{ projectId: id, subjectKey: "task:1", fingerprint: "revision", kind: "agent-question", title: "Request", detail: "needs your approval", evidence: [], urgency: 100, nextStep: "Inspect request" }], [], NOW.toISOString());
  return { ...ctx, app, helpers, id, calls: () => calls, setNow: (date: Date) => { now = date; }, fail: (value: boolean) => { fail = value; } };
}

describe("catalog routes and refresh cache", () => {
  it("coalesces concurrent refreshes, honors TTL, preserves failed snapshots and retries", async () => {
    const f = await fixture();
    try {
      const responses = await Promise.all([1, 2, 3].map(() => f.app.inject("/api/portfolio")));
      expect(responses.every((r) => r.statusCode === 200)).toBe(true);
      expect(f.calls()).toBe(1);
      await f.app.inject("/api/portfolio");
      expect(f.calls()).toBe(1);
      f.setNow(new Date(NOW.getTime() + 60_000));
      f.fail(true);
      const failed = (await f.app.inject("/api/portfolio")).json();
      expect(failed.stale).toBe(true);
      expect(failed.generatedAt).toBe(NOW.toISOString());
      expect(failed.inbox).toEqual([]);
      f.fail(false);
      const recovered = (await f.app.inject("/api/portfolio")).json();
      expect(recovered.stale).not.toBe(true);
      expect(f.calls()).toBe(3);
    } finally { await f.app.close(); }
  });

  it("serves no Today or Inbox and keeps the legacy rows untouched", async () => {
    const f = await fixture();
    try {
      const rows = f.repo.inbox(NOW, true);
      expect(rows).toHaveLength(1);
      const portfolio = (await f.app.inject({ method: "POST", url: "/api/refresh" })).json();
      expect(portfolio.today).toEqual([]);
      expect(portfolio.inbox).toEqual([]);
      expect(portfolio).not.toHaveProperty("history");
      expect(portfolio).not.toHaveProperty("newCount");
      expect(f.repo.inbox(NOW, true)).toEqual(rows);
      expect(f.helpers.attention(rows[0]!.id, "handled")).toBeNull();
      expect(f.repo.inbox(NOW, true)).toEqual(rows);
    } finally { await f.app.close(); }
  });

  it("retires attention, inbox, override and summary routes", async () => {
    const f = await fixture();
    try {
      const id = f.repo.inbox(NOW, true)[0]!.id;
      const post = (url: string, payload: object = {}) => f.app.inject({ method: "POST", url, payload });
      for (const url of [`/api/attention/${id}/handled`, "/api/attention/seen", `/api/inbox/${id}/dismiss`, `/api/projects/${f.id}/override`, `/api/projects/${f.id}/summary`]) {
        expect((await post(url, { ids: [id], pinned: true, recentFocus: "x" })).statusCode).toBe(404);
      }
      expect(f.repo.override(f.id)).toEqual({ pinned: false, hidden: false });
      expect(f.repo.summary(f.id)).toBeNull();
      expect((await f.app.inject("/api/issues")).statusCode).toBe(200);
      expect((await f.app.inject("/api/health")).statusCode).toBe(200);
    } finally { await f.app.close(); }
  });
});
