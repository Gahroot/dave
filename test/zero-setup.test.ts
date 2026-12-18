import { describe, expect, it, beforeAll } from "vitest";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { buildServer } from "../src/server/index.ts";
import { sourcePaths } from "../src/shared/paths.ts";
import type { Portfolio } from "../src/shared/types.ts";
import { openDb } from "../src/db/index.ts";
import { selectInChannel, tempDir, writeJson, writeText } from "./helpers.ts";

const root = tempDir("pcc-zero-");
const home = path.join(root, "home");
const appHome = path.join(root, "app");
const paths = sourcePaths(home, appHome);
let app: Awaited<ReturnType<typeof buildServer>>;

const iso = (hoursAgo: number) => new Date(Date.now() - hoursAgo * 3_600_000).toISOString();
const stamp = (hoursAgo: number) =>
  new Date(Date.now() - hoursAgo * 3_600_000).toISOString().replace(/[:.]/g, "-");

function gitRepo(dir: string, subject: string) {
  const git = (...args: string[]) =>
    execFileSync("git", args, {
      cwd: dir,
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: "t",
        GIT_AUTHOR_EMAIL: "t@t",
        GIT_COMMITTER_NAME: "t",
        GIT_COMMITTER_EMAIL: "t@t",
      },
    });
  git("init", "-q", "-b", "main");
  git("add", "-A");
  git("commit", "-qm", subject);
}

/** A busy project, a quiet one, and a stale one — no user input anywhere. */
const busy = path.join(home, "code", "busy");
const quiet = path.join(home, "code", "quiet");

beforeAll(async () => {
  // Busy: recent sessions across several days, a running task, uncommitted work.
  fs.mkdirSync(busy, { recursive: true });
  writeText(path.join(busy, "README.md"), "# Busy\n\nInvoicing portal.\n");
  gitRepo(busy, "add invoice export");
  writeText(path.join(busy, "scratch.txt"), "uncommitted");

  const busySessions = path.join(paths.ezcoder.sessions, "Users_x_busy");
  for (const [hours, request] of [
    [2, "wire the export screen to the invoice API"],
    [26, "earlier work on the schema"],
    [50, "set up the project"],
  ] as const) {
    writeText(
      path.join(busySessions, `${stamp(hours)}_s.jsonl`),
      `${JSON.stringify({ type: "session", timestamp: iso(hours), cwd: busy })}\n${JSON.stringify({
        type: "message",
        message: { role: "user", content: request },
      })}\n`,
    );
  }
  writeJson(path.join(paths.ezcoder.taskProjects, "busy", "meta.json"), { path: busy, name: "busy" });
  writeJson(path.join(paths.ezcoder.taskProjects, "busy", "tasks.json"), [
    { id: "t1", title: "wire export to the invoice API", status: "in-progress", updatedAt: iso(3) },
    { id: "t2", title: "schema migration", status: "done", updatedAt: iso(28) },
  ]);

  // Quiet: a real project, but nothing has happened for months.
  fs.mkdirSync(quiet, { recursive: true });
  writeText(path.join(quiet, "README.md"), "# Quiet\n\nAn old side project.\n");
  gitRepo(quiet, "initial commit");
  writeJson(paths.ezboss.links, { projects: [{ name: "quiet", cwd: quiet }] });

  app = await buildServer(paths);
});

async function portfolio(fresh = true): Promise<Portfolio> {
  const res = await app.inject({ method: fresh ? "POST" : "GET", url: fresh ? "/api/refresh" : "/api/portfolio" });
  expect(res.statusCode).toBeLessThan(400);
  return res.json() as Portfolio;
}

describe("first launch requires no setup", () => {
  it("does not create a compulsory chore from running and dirty facts alone", async () => {
    const p = await portfolio();
    expect(p.today.some((item) => item.projectName === "busy")).toBe(false);
    expect(p.inbox).toEqual([]);
  });
  it("opens with an honestly quiet Today and no setup gate", async () => {
    const p = await portfolio();
    expect(p.today).toEqual([]);
    // There is no onboarding flag, no classification, no setup queue.
    expect("onboardingRequired" in p).toBe(false);
    expect(JSON.stringify(p)).not.toMatch(/unclassified|setupIncomplete|classification/);
  });

  it("never ranks by activity: with no channel, every project is a catalog entry sorted by name", async () => {
    const p = await portfolio();
    expect(p.active).toEqual([]);
    expect(p.other.map((x) => x.name)).toEqual(["busy", "quiet"]);
    expect(p.other.every((x) => x.scanStatus !== "checked")).toBe(true);
  });

  it("deep-scans a project only once the owner selects it in a channel", async () => {
    const busyId = (await portfolio()).other.find((x) => x.name === "busy")!.id;
    const db = openDb(appHome);
    try { selectInChannel(db, [busyId]); } finally { db.close(); }
    const p = await portfolio();
    expect(p.active.map((x) => x.name)).toEqual(["busy"]);
    expect(p.other.map((x) => x.name)).toEqual(["quiet"]);
  });

  it("answers the four questions automatically for a channel-selected project", async () => {
    const p = await portfolio();
    const s = p.active.find((x) => x.name === "busy")!.summary;
    expect(s.recentFocus).toBe("wire the export screen to the invoice API");
    expect(s.completed).toContain("add invoice export");
    expect(s.unfinished).toBe("1 uncommitted file(s)");
    expect(s.suggestedNextAction).toBe("Review and commit the uncommitted work");
    expect(s.evidence.some((e) => e.kind === "ezcoder-task")).toBe(false);
  });

  it("shows the evidence behind the summary without demanding approval", async () => {
    const p = await portfolio();
    const s = p.active.find((x) => x.name === "busy")!.summary;
    expect(s.evidence.length).toBeGreaterThan(0);
    expect(s.evidence.some((e) => e.kind === "session")).toBe(true);
    expect(s.edited).toBe(false);
  });

  it("raises no issue simply because business metadata is absent, and creates no Inbox", async () => {
    const p = await portfolio();
    expect(p.issues).toEqual([]);
    expect(p.inbox).toEqual([]);
    expect(p.today).toEqual([]);
  });

  it("reuses the stored summary when nothing changed", async () => {
    const first = await portfolio();
    const second = await portfolio();
    const a = first.active.find((x) => x.name === "busy")!.summary;
    const b = second.active.find((x) => x.name === "busy")!.summary;
    expect(b.generatedAt).toBe(a.generatedAt);
  });

  it("does not regenerate when ignored EZ Coder tasks change", async () => {
    const before = (await portfolio()).active.find((x) => x.name === "busy")!.summary;
    writeJson(path.join(paths.ezcoder.taskProjects, "busy", "tasks.json"), [
      { id: "t1", title: "wire export to the invoice API", status: "blocked", updatedAt: iso(1) },
    ]);
    const after = (await portfolio()).active.find((x) => x.name === "busy")!.summary;
    expect(after).toEqual(before);
  });

  it("retires pin/hide overrides and summary corrections", async () => {
    const id = (await portfolio()).other.find((x) => x.name === "quiet")!.id;
    expect((await app.inject({ method: "POST", url: `/api/projects/${id}/override`, payload: { pinned: true } })).statusCode).toBe(404);
    expect((await app.inject({ method: "POST", url: `/api/projects/${id}/summary`, payload: { recentFocus: "x" } })).statusCode).toBe(404);
    expect((await portfolio()).other.map((x) => x.name)).toContain("quiet");
  });
});

describe("scan coverage", () => {
  it("deep-scans exactly the channel-selected projects among fifty, whatever their activity", async () => {
    const fixture = tempDir("pcc-scale-");
    const sources = sourcePaths(path.join(fixture, "home"), path.join(fixture, "app"));
    const links = [];
    const tasks = [];
    for (let n = 0; n < 50; n++) {
      const dir = path.join(sources.home, "code", `p${String(n).padStart(2, "0")}`);
      if (n !== 49) writeText(path.join(dir, "README.md"), "# Synthetic\nFixture context");
      writeJson(path.join(sources.ezcoder.taskProjects, String(n), "meta.json"), { path: dir, name: `p${n}` });
      writeJson(path.join(sources.ezcoder.taskProjects, String(n), "tasks.json"), [{ id: "ignored", title: "not imported", status: "pending" }]);
      links.push({ name: `p${n}`, cwd: dir });
      tasks.push({ project: `p${n}`, id: `t${n}`, title: n < 20 ? "needs your approval" : "ordinary task", status: "pending" });
    }
    writeJson(sources.ezboss.links, { projects: links });
    writeJson(sources.ezboss.plan, { tasks });
    const server = await buildServer(sources);
    try {
      const first = (await server.inject({ method: "POST", url: "/api/refresh" })).json<Portfolio>();
      expect(first.active).toHaveLength(0);
      expect(first.coverage).toMatchObject({ checked: 0, unavailable: 1, waitingOutsideCap: 0 });
      expect(first.inbox).toEqual([]);
      // Quiet, low-activity projects (no approval request) chosen by the owner.
      const chosen = first.other.filter((p) => ["p40", "p41", "p42"].includes(p.name)).map((p) => p.id);
      expect(chosen).toHaveLength(3);
      const db = openDb(sources.appHome);
      try { selectInChannel(db, chosen); } finally { db.close(); }
      const second = (await server.inject({ method: "POST", url: "/api/refresh" })).json<Portfolio>();
      expect(second.active.map((p) => p.name)).toEqual(["p40", "p41", "p42"]);
      expect(second.coverage).toMatchObject({ checked: 3 });
      expect(second.other.every((p) => p.scanStatus !== "checked")).toBe(true);
      expect(second.inbox).toEqual([]);
      writeText(sources.ezboss.plan, "{broken");
      const failed = (await server.inject({ method: "POST", url: "/api/refresh" })).json<Portfolio>();
      expect(failed.coverage!.unavailable).toBeGreaterThan(0);
      expect(failed.issues.length).toBeGreaterThan(0);
    } finally { await server.close(); }
  });
});
