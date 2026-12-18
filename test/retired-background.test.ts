import { afterEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import type { FastifyInstance } from "fastify";
import { buildServer } from "../src/server/index.ts";
import { sourcePaths } from "../src/shared/paths.ts";
import { openDb } from "../src/db/index.ts";
import { memoryKeyStore } from "../src/meetings/credentials.ts";
import { canonicalPath } from "../src/core/canonical-path.ts";
import { meetingStore } from "../src/meetings/store.ts";
import { meetingFixture } from "./meeting-fixtures.ts";
import type { Portfolio } from "../src/shared/types.ts";
import { selectInChannel, tempDir, writeJson, writeText } from "./helpers.ts";

/**
 * A01/A23 (docs/channels.md): the busywork machinery is retired. A refresh and a meeting re-import create no Inbox or
 * attention rows, no recommendation log, no plan proposals/objectives and no channel rows; the retired routes are gone;
 * Pew2's read-only feeds still answer; only channel-selected projects are deep-scanned.
 */
const apps: FastifyInstance[] = []; const roots: string[] = [];
afterEach(async () => { for (const a of apps.splice(0)) await a.close(); for (const r of roots.splice(0)) fs.rmSync(r, { recursive: true, force: true }); });

const T0 = new Date();
const MEETING = (id: number) => ({
  title: `Acme weekly ${id}`, meeting_title: null, recording_id: id, url: `https://fathom.video/calls/${id}`, share_url: null,
  created_at: new Date(T0.getTime() - 3_600_000).toISOString(), recording_start_time: new Date(T0.getTime() - 7_200_000).toISOString(),
  recording_end_time: new Date(T0.getTime() - 3_600_000).toISOString(), calendar_invitees_domains_type: "one_or_more_external",
  calendar_invitees: [{ name: "Jane", email: "jane@acme.example", email_domain: "acme.example", is_external: true, matched_speaker_display_name: null }],
  recorded_by: { name: "Dave", email: "dave@studio.example", email_domain: "studio.example" },
});

function gitRepo(dir: string): void {
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", "-C", dir, ...args], { stdio: "ignore" });
  git("init", "-q", "-b", "main"); git("add", "-A"); git("commit", "-qm", "recent work");
}

async function fixture() {
  const root = tempDir("dave-retired-"); roots.push(root);
  const paths = sourcePaths(path.join(root, "home"), path.join(root, "app"));
  const names = ["alpha", "bravo", "charlie", "delta"];
  const dirs = names.map((n) => path.join(paths.home, "code", n));
  for (const dir of dirs) { writeText(path.join(dir, "README.md"), `# ${path.basename(dir)}\n\nFixture.\n`); gitRepo(dir); }
  writeJson(paths.ezboss.links, { projects: names.map((name, i) => ({ name, cwd: dirs[i] })) });
  // An approval request on an unselected project: the old ranking would have put it first and raised it in the Inbox.
  writeJson(paths.ezboss.plan, { tasks: [{ project: "alpha", id: "t1", title: "needs your approval to publish", status: "pending" }] });

  let meetings = [MEETING(5001)];
  const fathom = (async (input: string | URL | Request) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith("/transcript")) return Response.json({ transcript: [{ speaker: { display_name: "Dave", matched_calendar_invitee_email: null }, text: "I will send the export by Friday and we agreed on it.", timestamp: "00:00:10" }] });
    return Response.json({ limit: null, next_cursor: null, items: meetings });
  }) as typeof fetch;
  const app = await buildServer(paths, { meetings: { keyStore: memoryKeyStore(), fetch: fathom, openAIConnected: () => false, inference: async () => "{}" } });
  apps.push(app);
  const headers = { host: "localhost:4317", origin: "http://localhost:4317" };
  const token = (await app.inject({ url: "/api/security/csrf", headers })).json().token as string;
  const db = openDb(paths.appHome);
  const ids = () => Object.fromEntries(names.map((n, i) => [n, (db.prepare("SELECT id FROM projects WHERE canonical_path = ?").get(canonicalPath(dirs[i]!)) as { id: string }).id]));
  const count = (table: string) => (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
  return {
    app, db, paths, ids, count, headers,
    setMeetings: (list: ReturnType<typeof MEETING>[]) => { meetings = list; },
    get: (url: string) => app.inject({ url, headers }),
    send: (method: "POST" | "PUT" | "PATCH", url: string, payload: object = {}) => app.inject({ method, url, headers: { ...headers, "x-dave-csrf": token }, payload }),
    async idle() {
      for (let i = 0; i < 200; i++) {
        const s = (await app.inject({ url: "/api/meetings/status", headers })).json();
        if (!s.sync.running && s.analysis.running === null && s.analysis.queued.length === 0) return;
        await new Promise((r) => setTimeout(r, 5));
      }
      throw new Error("sync did not finish");
    },
  };
}

const CHANNEL_TABLES = ["channels", "channel_phases", "channel_sources", "channel_entries", "channel_facts", "channel_changes", "channel_reminders",
  "channel_understanding", "channel_outcomes", "channel_evidence", "channel_decisions", "channel_feedback", "channel_briefs", "channel_terms",
  "channel_commercial_events", "channel_legacy_imports"];

describe("retired background behaviour", () => {
  it("a refresh and a meeting re-import create no queue, ledger, plan or channel rows; only selected projects are deep-scanned", async () => {
    const f = await fixture();
    try {
      const first = (await f.send("POST", "/api/refresh")).json() as Portfolio;
      expect([...first.active, ...first.other].map((p) => p.name).sort()).toEqual(["alpha", "bravo", "charlie", "delta"]);
      expect(first.active).toEqual([]);
      expect(first.coverage).toMatchObject({ checked: 0 });
      expect(f.count("project_summaries")).toBe(0);

      // The owner selects bravo and delta; charlie was selected once and removed.
      const ids = f.ids();
      selectInChannel(f.db, [ids.bravo!, ids.delta!, ids.charlie!]);
      f.db.prepare("UPDATE channel_sources SET removed_at = ? WHERE ref = ?").run(T0.toISOString(), ids.charlie!);
      // Open, firm meeting promises on every project: the old pipeline turned these into Inbox rows and plan proposals.
      const at = T0.toISOString();
      meetingStore(f.db).upsertMeeting(meetingFixture("4000", { startedAt: at, createdAt: at }), at);
      const item = f.db.prepare(`INSERT INTO meeting_items(id, recording_id, kind, text, quote, at_seconds, speaker, speaker_role, project_id, due_date, status, strength, strength_source, created_at, updated_at)
        VALUES (?, '4000', 'commitment', ?, 'I will do it', 10, 'Dave', 'me', ?, ?, 'open', 'firm', 'model', ?, ?)`);
      Object.values(ids).forEach((pid, i) => item.run(`mi-${String(i).padStart(24, "0")}`, `Deliver part ${i}`, pid, at.slice(0, 10), at, at));
      const channelRows = CHANNEL_TABLES.map((t) => [t, f.count(t)]);

      const second = (await f.send("POST", "/api/refresh")).json() as Portfolio;
      expect(second.active.map((p) => p.name)).toEqual(["bravo", "delta"]);
      expect(second.coverage).toMatchObject({ checked: 2 });
      expect(second.other.every((p) => p.scanStatus !== "checked")).toBe(true);
      const summarized = (f.db.prepare("SELECT project_id FROM project_summaries ORDER BY project_id").all() as { project_id: string }[]).map((r) => r.project_id);
      expect(summarized).toEqual([ids.bravo!, ids.delta!].sort());
      expect(second.today).toEqual([]);
      expect(second.inbox).toEqual([]);

      // Meeting re-import: two syncs with a new recording each time.
      expect((await f.send("POST", "/api/meetings/key", { key: "fixture-fathom-key-0123456789" })).statusCode).toBe(200);
      expect((await f.send("POST", "/api/meetings/settings", { fathomEmail: "dave@studio.example" })).statusCode).toBe(200);
      expect((await f.send("POST", "/api/meetings/sync")).statusCode).toBe(202);
      await f.idle();
      f.setMeetings([MEETING(5001), MEETING(5002)]);
      expect((await f.send("POST", "/api/meetings/sync")).statusCode).toBe(202);
      await f.idle();
      expect(f.count("meetings")).toBeGreaterThanOrEqual(3);
      await f.send("POST", "/api/refresh");

      // The work watcher covers only channel-selected projects (never charlie, removed, or alpha, unselected).
      expect((await f.send("POST", "/api/intel/work/poll")).statusCode).toBe(200);
      const watched = (f.db.prepare("SELECT key FROM work_cursors WHERE source = 'git' ORDER BY key").all() as { key: string }[]).map((r) => r.key);
      expect(watched).toEqual([ids.bravo!, ids.delta!].sort());

      for (const table of ["inbox_items", "recommendation_log", "recommendation_skips", "intel_proposals", "intel_objectives", "intel_items", "intel_reconcile", "triage_batches"]) {
        expect([table, f.count(table)]).toEqual([table, 0]);
      }
      expect(CHANNEL_TABLES.map((t) => [t, f.count(t)])).toEqual(channelRows);
      expect((f.db.prepare("SELECT COUNT(*) AS n FROM meeting_items WHERE status != 'open' OR suggested_status IS NOT NULL").get() as { n: number }).n).toBe(0);
    } finally { f.db.close(); }
  });

  it("retired routes are gone; Pew2's read-only briefing and proposals still answer", async () => {
    const f = await fixture();
    try {
      await f.send("POST", "/api/refresh");
      const pid = f.ids().alpha!;
      const gets = ["/api/intel/next", "/api/intel/focus", "/api/delivery/queue", "/api/delivery/roadmaps", `/api/projects/${pid}/delivery`, "/api/triage/batches"];
      for (const url of gets) expect([url, (await f.get(url)).statusCode]).toEqual([url, 404]);
      const posts: ["POST" | "PUT" | "PATCH", string][] = [
        ["POST", "/api/intel/next/0123456789abcdef/act"], ["POST", "/api/intel/recommendations/suggestions/apply"],
        ["POST", "/api/triage/preview"], ["POST", "/api/triage/apply"], ["POST", "/api/triage/undo"],
        ["POST", "/api/attention/seen"], ["POST", "/api/attention/x/handled"], ["POST", "/api/inbox/x/dismiss"],
        ["POST", `/api/projects/${pid}/override`], ["POST", `/api/projects/${pid}/summary`],
        ["POST", "/api/intel/reconcile"], ["PUT", `/api/intel/projects/${pid}/outcome`], ["PUT", `/api/intel/projects/${pid}/direction`],
        ["POST", `/api/intel/projects/${pid}/notes`], ["POST", `/api/intel/projects/${pid}/items`], ["POST", `/api/intel/projects/${pid}/finish-line`],
        ["POST", "/api/intel/proposals/0123456789abcdef/accept"], ["POST", "/api/intel/items/0123456789abcdef/verify"],
      ];
      for (const [method, url] of posts) expect([method, url, (await f.send(method, url, { op: "copy" })).statusCode]).toEqual([method, url, 404]);

      const briefing = await f.get("/api/intel/briefing?caller=pew");
      expect(briefing.statusCode).toBe(200);
      const proposals = await f.get("/api/intel/proposals");
      expect(proposals.statusCode).toBe(200);
      expect(proposals.json().schema).toBe("dave.objective-proposal-list/v1");
      expect((await f.get(`/api/intel/projects/${pid}`)).statusCode).toBe(200);
      // Retained: catalog, meetings, ask, work settings, agent history, mobile.
      for (const url of ["/api/portfolio", "/api/meetings/recordings", "/api/meetings/status", "/api/intel/work/settings", "/api/agents", "/api/mobile/pairing"]) {
        const res = await f.get(url);
        expect([url, res.statusCode === 404]).toEqual([url, false]);
      }
    } finally { f.db.close(); }
  });
});
