/**
 * DAVE fixture server for the cross-repo end-to-end check (DAVE → Pew → EZ Coder Play). Dev/test only; never imported
 * by src/. Boots DAVE's real server (buildServer) on an explicit loopback port with isolated storage and an isolated
 * home, a fake Fathom (no key, offline fetch) and a fake model, then seeds synthetic meetings so
 * GET /api/intel/proposals yields one executable proposal spanning both fixture repos plus non-executable ones.
 *
 * Usage:
 *   DAVE_FIXTURE_ROOT=/tmp/e2e/dave \
 *   DAVE_FIXTURE_REPOS=/tmp/e2e/repos/storefront:/tmp/e2e/repos/billing \
 *   DAVE_FIXTURE_PORT=4391 \
 *   node --experimental-strip-types scripts/e2e-fixture-server.ts
 *
 *   DAVE_FIXTURE_ROOT   fixture folder (created; a non-empty folder must carry the .dave-e2e-fixture marker).
 *                       Storage goes to <root>/app (PCC_HOME), the fixture home to <root>/home (HOME).
 *   DAVE_FIXTURE_REPOS  two absolute paths to existing git repositories, joined by ":". Folder names must be at least
 *                       4 characters (DAVE matches related projects by name).
 *   DAVE_FIXTURE_PORT   loopback port; 0 or unset picks a free one. 4317 and 4318 (the real DAVE ports) are refused.
 *
 * Prints `DAVE_FIXTURE_READY <origin>` once seeded, then serves until SIGINT/SIGTERM. Callers use that exact origin as
 * the Origin header (CSRF from GET /api/security/csrf, like Pew). Nothing here reads the Keychain or calls Fathom or
 * OpenAI; the meetings are seeded as analysis would have stored them (the extraction model is not run).
 */
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { spawn } from "node:child_process";
import { buildServer } from "../src/server/index.ts";
import { sourcePaths } from "../src/shared/paths.ts";
import { localBrowserOrigins } from "../src/server/request-guard.ts";
import { createProviderService } from "../src/providers/index.ts";
import { OpenAIAuth } from "../src/providers/openai-auth.ts";
import { PlanningFailure } from "../src/providers/openai.ts";
import { credentialStore } from "../src/providers/openai-storage.ts";
import { memoryKeyStore } from "../src/meetings/credentials.ts";
import { meetingStore } from "../src/meetings/store.ts";
import { openDb } from "../src/db/index.ts";
import { canonicalPath } from "../src/core/canonical-path.ts";
import { repo as makeRepo } from "../src/db/repo.ts";
import { intelService } from "../src/intel/service.ts";

const MARKER = ".dave-e2e-fixture";
const fail = (message: string): never => { console.error(`e2e-fixture: ${message}`); process.exit(1); };

const rootArg = process.env.DAVE_FIXTURE_ROOT ?? fail("set DAVE_FIXTURE_ROOT to a fixture folder");
const root = path.resolve(rootArg);
if (fs.existsSync(root) && fs.readdirSync(root).length && !fs.existsSync(path.join(root, MARKER))) fail(`refusing ${root}: not empty and not a DAVE e2e fixture`);
fs.mkdirSync(root, { recursive: true });
fs.writeFileSync(path.join(root, MARKER), "DAVE e2e fixture\n");
const home = path.join(fs.realpathSync(root), "home"), appHome = path.join(fs.realpathSync(root), "app");

// Everything that falls back to os.homedir() must see the fixture home: re-run under the isolated HOME/PCC_HOME.
if (process.env.HOME !== home || process.env.PCC_HOME !== appHome) {
  fs.mkdirSync(home, { recursive: true });
  const child = spawn(process.execPath, [...process.execArgv, ...process.argv.slice(1)], { stdio: "inherit", env: { ...process.env, HOME: home, PCC_HOME: appHome } });
  for (const sig of ["SIGINT", "SIGTERM"] as const) process.once(sig, () => child.kill(sig));
  child.on("exit", (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
} else {
  await main();
}

type Call = (url: string, payload?: object) => Promise<any>;
async function seedChannels(post: Call, get: Call, nameA: string, nameB: string): Promise<void> {
  const northline = (await post("/api/channels", { name: "Northline Advisors", client: "Northline", kind: "client", purpose: "Phase 1 acceptance of the export. Leave the sales calls out.", group: "Clients" })).channel.id as string;
  await post("/api/channels", { name: "Fieldstone Services", client: "Fieldstone", kind: "client", group: "Clients" });
  await post("/api/channels", { name: "Daybook", kind: "internal", group: "Products" });
  const catalog = await get("/api/channels/catalog?q=") as { projects: { id: string; name: string }[] };
  const items = catalog.projects.filter((p) => p.name === nameA || p.name === nameB)
    .map((p) => ({ kind: "project", ref: p.id, role: p.name === nameB ? "comparison" : "primary", roleNote: p.name === nameB ? "old importer, comparison only" : null }));
  if (items.length) await post(`/api/channels/${northline}/sources`, { items });
  await post(`/api/channels/${northline}/talk`, { text: "Northline: the totals still didn't match on Friday. Jen sends another sample Wednesday. Don't start Phase 2 yet." });
}

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => { const a = s.address(); s.close(() => (a && typeof a === "object" ? resolve(a.port) : reject(new Error("no port")))); });
  });
}

async function main(): Promise<void> {
  const repos = (process.env.DAVE_FIXTURE_REPOS ?? "").split(path.delimiter).filter(Boolean).map((p) => path.resolve(p));
  if (repos.length !== 2) fail("DAVE_FIXTURE_REPOS must name exactly two repositories joined by ':'");
  const [repoA, repoB] = repos.map((r) => {
    if (!fs.existsSync(path.join(r, ".git"))) fail(`${r} is not a git repository`);
    const real = fs.realpathSync(r);
    if (path.basename(real).length < 4) fail(`${real}: folder name must be at least 4 characters`);
    return real;
  }) as [string, string];
  const nameA = path.basename(repoA), nameB = path.basename(repoB);
  const requested = Number(process.env.DAVE_FIXTURE_PORT ?? 0);
  if (!Number.isInteger(requested) || requested < 0 || requested > 65535) fail("DAVE_FIXTURE_PORT must be a port number");
  if (requested === 4317 || requested === 4318) fail("ports 4317/4318 belong to the real DAVE; pick another");
  const port = requested || await freePort();

  // Discovery: the two repos, linked the way EZBoss links projects. No other source exists in the fixture home.
  const links = path.join(home, ".ezcoder", "boss", "links.json");
  fs.mkdirSync(path.dirname(links), { recursive: true });
  fs.writeFileSync(links, JSON.stringify({ projects: [{ cwd: repoA, name: nameA }, { cwd: repoB, name: nameB }] }, null, 2));

  const offline = (async () => { throw new Error("e2e-fixture: network is off"); }) as typeof fetch;
  // Fake Fathom: no key is saved, so nothing syncs; if anything did call it, it would see an empty account.
  const fathom = (async () => Response.json({ limit: null, next_cursor: null, items: [] })) as typeof fetch;
  // Fake model: an empty analysis (meetings below are seeded as already analyzed).
  const emptyAnalysis = async (): Promise<string> => JSON.stringify({ summary: { headline: "Fixture", overview: "", direction: [] }, my_commitments: [], client_suggestions: [], client_pain_points: [], decisions: [], status_updates: [] });
  const noModel = async (): Promise<string> => { throw new PlanningFailure("connection_required"); };

  const paths = sourcePaths(home, appHome);
  const origin = `http://127.0.0.1:${port}`;
  const app = await buildServer(paths, {
    browserOrigins: localBrowserOrigins(port),
    providers: createProviderService({ authFactory: () => new OpenAIAuth("session", { store: credentialStore("session"), fetch: offline }), inference: noModel }),
    meetings: { keyStore: memoryKeyStore(), fetch: fathom, inference: emptyAnalysis, openAIConnected: () => false },
    voice: { fetch: offline },
    startWorkWatcher: process.env.DAVE_FIXTURE_WATCH === "1",
  });
  if (process.env.EZ_WORKBENCH_SANDBOX_KEY && process.env.NODE_ENV !== 'production') {
    const { registerWorkbench } = await import('../src/ez-workbench/actions.ts');
    registerWorkbench(app,origin);
  }
  await app.listen({ port, host: "127.0.0.1" });

  const headers = { origin, host: `127.0.0.1:${port}` };
  const csrf = (await app.inject({ url: "/api/security/csrf", headers })).json().token as string;
  const post = async (url: string, payload: object = {}) => {
    const res = await app.inject({ method: "POST", url, headers: { ...headers, "x-dave-csrf": csrf }, payload });
    if (res.statusCode >= 400) fail(`${url} → ${res.statusCode} ${res.body}`);
    return res.json();
  };
  await post("/api/refresh");

  // Synthetic meetings, stored as Fathom import + analysis would store them.
  const db = openDb(appHome);
  try {
    // DAVE keys projects by canonicalPath() (lower-cased on case-insensitive systems); proposals report the real path.
    const idOf = (p: string): string => (db.prepare("SELECT id FROM projects WHERE canonical_path = ?").get(canonicalPath(p)) as { id: string } | undefined)?.id ?? fail(`${p} was not discovered`);
    const pA = idOf(repoA), pB = idOf(repoB);
    const meetings = meetingStore(db);
    const at = new Date().toISOString();
    const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
    const meeting = (id: string, title: string, projectId: string) => {
      const startedAt = new Date(Date.now() - 86_400_000).toISOString();
      meetings.upsertMeeting({ recordingId: id, title, calendarTitle: null, url: `https://fathom.example/calls/${id}`, shareUrl: null, createdAt: startedAt, startedAt, endedAt: startedAt,
        recordedBy: "owner@studio.example", external: true, attendees: [{ name: "Owner", email: "owner@studio.example", domain: "studio.example", external: false, speakerName: "Owner" },
          { name: "Client", email: "client@acme.example", domain: "acme.example", external: true, speakerName: "Client" }] }, at);
      meetings.setMeetingProject(id, projectId, "user", at);
    };
    const item = db.prepare(`INSERT OR IGNORE INTO meeting_items(id, recording_id, kind, text, quote, at_seconds, speaker, speaker_role, project_id, due_date, status, strength, strength_source, created_at, updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?, 'open', ?, 'model', ?, ?)`);
    meeting("900001", "Acme weekly sync", pA);
    // 1. A firm commitment that names both repositories → one executable proposal with two targets.
    item.run("mi-e2e000000000000000000001", "900001", "commitment", `Build the invoice export in ${nameA} using the ${nameB} API`,
      "We really need the invoice export before the board meets, the finance team keeps asking me", 60, "Owner", "me", pA, day(7), "firm", at, at);
    // 2. A tentative idea → listed, never executable.
    item.run("mi-e2e000000000000000000002", "900001", "suggestion", "Maybe add a dark mode someday",
      "It would be cool to have a dark mode at some point, no rush at all", 120, "Client", "client", pA, null, "tentative", at, at);
    // 3. A human-only step → listed, never executable.
    item.run("mi-e2e000000000000000000003", "900001", "commitment", "Schedule the training walkthrough with the client team",
      "Let us book a walkthrough with my whole team next week please", 180, "Owner", "me", pA, day(5), "firm", at, at);

    // The reconcile and Decisions routes are retired (docs/channels.md), so the fixture seeds the old plan in-process:
    // reconcile once, then confirm the promises DAVE heard, so the build is "confirmed".
    const repo = makeRepo(db);
    const intel = intelService(db, { latest: () => repo.latest() });
    try {
      await intel.reconcile();
      for (const projectId of [pA, pB]) {
        for (const p of intel.projectIntel(projectId).proposals.filter((x) => x.kind === "new_commitment" && x.status === "pending")) intel.resolveProposal(p.id, true, null);
      }
    } finally { intel.close(); }
  } finally { db.close(); }

  const list = (await app.inject({ url: "/api/intel/proposals", headers })).json() as { proposals: { executable: boolean; targets: unknown[] }[] };
  if (!list.proposals.some((p) => p.executable && p.targets.length === 2)) fail("seeding did not yield an executable two-repository proposal");

  // Optional synthetic channel portfolio for browser checks of the web UI (DAVE_FIXTURE_CHANNELS=1). Owner-created only:
  // three channels in the owner's order, one with sources and an owner update. Talk falls back to a saved note (no model).
  if (process.env.DAVE_FIXTURE_CHANNELS === "1") {
    const get = async (url: string) => {
      const res = await app.inject({ url, headers });
      if (res.statusCode >= 400) fail(`${url} → ${res.statusCode} ${res.body}`);
      return res.json();
    };
    await seedChannels(post, get, nameA, nameB);
  }

  console.log(`DAVE_FIXTURE_READY ${origin}`);
  let stopping = false;
  const shutdown = () => { if (!stopping) { stopping = true; void app.close().catch(() => { process.exitCode = 1; }); } };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
}
