import { afterEach, describe, expect, it } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import { createNextService } from "../src/intel/next.ts";
import { itemId } from "../src/intel/store.ts";
import type { AttentionState } from "../src/intel/types.ts";
import { memoryKeyStore } from "../src/meetings/credentials.ts";
import { createMeetingService } from "../src/meetings/service.ts";
import { buildGateway } from "../src/mobile/gateway.ts";
import { newDeviceId, newRequestId, openResponse, randomRootKey, roomId, ROOM_HEADER, RPC_PATH, sealRequest } from "../src/mobile/protocol.ts";
import { registerIntelRoutes } from "../src/server/intel-routes.ts";
import { registerMeetingRoutes } from "../src/server/meeting-routes.ts";
import { registerNextRoutes } from "../src/server/next-routes.ts";
import { localBrowserOrigins, registerRequestGuard } from "../src/server/request-guard.ts";
import { insertEvent, readWorkEvidence } from "../src/work/store.ts";
import { intelHarness } from "./intel-fixture.ts";
import { fakeLedger } from "./intel-prepare-fixture.ts";

const apps: FastifyInstance[] = [];
const fixtures: ReturnType<typeof intelHarness>[] = [];
afterEach(async () => {
  for (const app of apps.splice(0)) await app.close();
  for (const h of fixtures.splice(0)) h.close();
});
const start = "2026-10-12T09:00:00.000Z";
const headers = { host: "localhost:4317", origin: "http://localhost:4317" };
const promise = "mi-aaaaaaaaaaaaaaaaaaaaaaaa";
const quote = "I will prepare that private spreadsheet for you by Friday";
const title = "Prepare the confidential export";

function world() {
  let clock = new Date(start);
  const now = () => clock;
  const h: ReturnType<typeof intelHarness> = intelHarness([{ id: "p1", name: "Store" }, { id: "p2", name: "Billing" }], {
    workEvidence: (id) => readWorkEvidence(h.db, id, now()),
  });
  fixtures.push(h);
  const { db, intel } = h;
  const meetings = createMeetingService(db, { now, keyStore: memoryKeyStore(), openAIConnected: () => false, fetch: async () => { throw Error("offline"); } });
  const app = Fastify();
  apps.push(app);
  registerRequestGuard(app, localBrowserOrigins(4317));
  registerIntelRoutes(app, intel);
  registerMeetingRoutes(app, meetings);
  registerNextRoutes(app, createNextService({ db, intel, now, meetings, ledger: fakeLedger().ledger, work: { progress: () => [] } }));
  const get = async (url: string) => {
    const res = await app.inject({ url, headers });
    expect(res.statusCode).toBe(200);
    return res.json();
  };
  return { ...h, app, get, at(iso: string) { clock = new Date(iso); h.setNow(iso); },
    // GET /api/intel/focus is retired (docs/channels.md); the same state still feeds Pew2's read-only briefing.
    focus: async (): Promise<AttentionState> => JSON.parse(JSON.stringify(intel.focus())) as AttentionState,
    changes: () => db.prepare("SELECT total_changes() AS n").get(),
  };
}

describe("PEW attention: state, not a notification ledger", () => {
  it("watches a quiet Friday, reserves review time, crosses midnight and recovers off the top queue", async () => {
    const w = world();
    const { intel } = w;
    for (let n = 0; n < 11; n++) {
      const id = `busy${n}`;
      w.db.prepare("INSERT INTO projects VALUES(?,?,?,?,?)").run(id, `/test/${id}`, id, start, start);
      intel.addItem(id, { title: "Urgent unrelated work", kind: "requirement", dueDate: "2026-10-01" });
    }
    intel.addItem("p1", { kind: "commitment", title, dueDate: "2026-10-16" });
    intel.addItem("p2", { kind: "commitment", title: "Reconcile totals" });
    const key = itemId("p1", "commitment", title);
    expect(intel.focus().projects.slice(0, 10).some((p) => p.projectId === "p2")).toBe(false);
    expect((await w.app.inject({ url: "/api/intel/briefing" })).statusCode).toBe(403);
    expect((await w.app.inject({ url: "/api/intel/focus", headers })).statusCode).toBe(404);
    const writes = w.changes();
    const initial = await w.focus();
    expect(initial.attention).toEqual([]);
    expect(initial.attentionPlan).toHaveLength(2);
    const id = initial.attentionPlan[0]!.id;
    expect(id).toMatch(/^[a-f0-9]{16}$/);
    expect(id).not.toBe(key);
    const nextCheckAt = "2026-10-14T00:00:00.000Z";
    const dueAt = "2026-10-16T23:59:59.999Z";
    expect(initial.attentionPlan[0]).toMatchObject({ projectId: "p1", dueAt, nextCheckAt, reviewBy: nextCheckAt });
    w.at("2026-10-13T23:59:59.999Z");
    expect((await w.focus()).attentionPlan).toEqual(initial.attentionPlan);
    w.at(nextCheckAt);
    const row = { id, projectId: "p1", projectName: "Store", kind: "due_soon", dueAt, nextCheckAt };
    expect((await w.focus()).attention).toEqual([row]);
    w.at(dueAt);
    expect((await w.focus()).attention).toEqual([row]);
    w.at("2026-10-17T00:00:00Z");
    const late = { ...row, kind: "overdue" };
    expect((await w.focus()).attention).toEqual([late]);
    w.at("2026-10-19T09:00:00Z");
    const rows = [late, { id: initial.attentionPlan[1]!.id, projectId: "p2", projectName: "Billing", kind: "follow_up", nextCheckAt: "2026-10-19T09:00:00.000Z" }];
    expect((await w.get("/api/intel/briefing")).attention).toEqual(rows);
    expect((await w.focus()).attention).toEqual(rows);
    expect(w.changes()).toEqual(writes);
    for (let i = 0; i < 2; i++) expect((await w.get("/api/intel/briefing?caller=pew")).attention).toEqual(rows);
    expect(w.db.prepare("SELECT caller FROM briefing_cursors").all()).toEqual([{ caller: "pew" }]);
    intel.patchItem(key, { status: "done" });
    expect((await w.focus()).attention).toEqual(rows.slice(1));
  });

  it("folds a meeting into one commitment, surfaces a proposed move, then replaces the old review deadline", () => {
    const w = world();
    w.addItem({ id: promise, recordingId: "105", text: title, due: "2026-10-13", quote });
    const { intel } = w;
    const first = intel.focus().attention[0]!;
    expect(first.kind).toBe("due_soon");
    intel.reconcileSync();
    const confirm = intel.focus().decisions.find((p) => p.kind === "new_commitment")!;
    expect(intel.focus().attention).toEqual([first]);
    intel.resolveProposal(confirm.id, true, null);
    w.meetings.editItem(promise, { dueDate: "2026-10-16" }, start);
    intel.reconcileSync();
    const change = intel.focus().decisions.find((p) => p.kind === "deadline_change")!;
    expect(intel.focus().attentionPlan[0]).toMatchObject({ decisions: ["deadline_change"], dueAt: first.dueAt });
    intel.resolveProposal(change.id, true, null);
    expect(intel.focus().attention).toEqual([]);
    expect(intel.focus().attentionPlan[0]).toMatchObject({ id: first.id, reviewBy: "2026-10-14T00:00:00.000Z", decisions: [] });
    w.at("2026-10-14T12:00:00Z");
    expect(intel.focus().attention).toMatchObject([{ id: first.id, kind: "due_soon", dueAt: "2026-10-16T23:59:59.999Z" }]);
    intel.patchItem(change.itemId!, { dueDate: "2026-10-12", status: "in_progress" });
    expect(intel.focus().attention).toMatchObject([{ id: first.id, kind: "overdue" }]);
    w.meetings.setStrength(promise, "tentative", start);
    expect(intel.focus().attentionPlan).toEqual([]); // even while locked
    w.meetings.setStrength(promise, "firm", start);
    w.meetings.setItemStatus(promise, { status: "done", source: "user", note: null }, start);
    expect(intel.focus().attentionPlan).toEqual([]);
  });

  it("excludes noise and stale backing, but keeps a Looks done? decision until answered", async () => {
    const w = world();
    const { intel } = w;
    for (const status of ["done", "dropped", "obsolete"] as const) {
      intel.addItem("p2", { kind: "commitment", title: status, dueDate: "2026-10-01" });
      intel.patchItem(itemId("p2", "commitment", status), { status });
    }
    w.addItem({ id: "legacy", recordingId: "100", text: "Maybe add a spreadsheet", strength: null, due: "2026-10-01" });
    w.addItem({ id: "old", recordingId: "100", text: "Cancel the sample", status: "dropped" });
    w.addItem({ id: "ask", recordingId: "100", text: "New project request", kind: "suggestion", due: "2026-10-01" });
    w.addItem({ id: promise, recordingId: "100", text: title, quote, status: "looks_done", due: "2026-02-31" });
    const result = await w.focus();
    expect(result.attention).toHaveLength(1);
    expect(result.attention[0]).not.toHaveProperty("dueAt");
    expect(result.attention[0]?.kind).toBe("decision");
    expect(result.attentionPlan[0]).toMatchObject({ reasons: ["date_unknown", "looks_done"], decisions: ["review_suggestion"] });
    expect(w.meetings.item(promise)?.status).toBe("looks_done");
    w.meetings.setItemStatus(promise, { status: "open", source: "user", note: null }, start);
    intel.reconcileSync();
    expect(intel.focus().attentionPlan).toMatchObject([{ decisions: ["new_commitment"] }]);
    intel.patchItem(itemId("p1", "commitment", title), { status: "dropped" });
    expect(intel.focus().attentionPlan).toEqual([]);
  });

  it("uses only linked work; a revision after verification requires fresh evidence, never delivery or closure", () => {
    const w = world();
    const { intel } = w;
    intel.addItem("p1", { kind: "commitment", title });
    const key = itemId("p1", "commitment", title);
    const event = (id: string, at: string, link: "explicit" | "title", outcome: "completed" | "failed") => insertEvent(w.db, {
      id, projectId: "p1", source: "ezcoder", ref: id, kind: "run_finished", outcome, title, summary: quote, at,
      objectiveId: null, itemIds: [key], link, observedAt: at,
    });
    event("unrelated", start, "title", "completed");
    event("failed", start, "explicit", "failed");
    expect(intel.focus().attentionPlan[0]?.evidence).toBe("not_implemented");
    const delivered = "2026-10-13T09:00:00.000Z";
    w.at(delivered);
    event("observed", delivered, "explicit", "completed");
    intel.reconcileSync();
    expect(intel.store.item(key)?.evidenceState).toBe("implementation_observed");
    const check = intel.focus().attentionPlan[0]!;
    expect(check).toMatchObject({ evidence: "implementation_observed", nextCheckAt: "2026-10-14T09:00:00.000Z" });
    expect(check.reasons).toContain("work_unverified");
    w.at(check.nextCheckAt);
    expect(intel.focus().attention).toMatchObject([{ kind: "follow_up", id: check.id }]);
    intel.patchItem(key, { evidenceState: "verified" });
    expect(intel.focus().attentionPlan[0]).toMatchObject({ evidence: "verified", decisions: ["confirm_delivery"] });
    w.at("2026-10-15T10:00:00Z");
    event("new-total", "2026-10-15T09:00:00.000Z", "explicit", "completed");
    expect(intel.focus().attentionPlan[0]).toMatchObject({ evidence: "implementation_observed", decisions: ["recheck_work"], reasons: expect.arrayContaining(["proof_outdated"]) });
    expect(intel.store.item(key)).toMatchObject({ evidenceState: "verified", status: "open" });
    intel.verifyItem(key); // explicit owner operation only
    expect(intel.focus().attentionPlan).toEqual([]);
  });

  it("withdraws an early dependency check when input arrives; a missing input still leaves review time", () => {
    const { intel, at } = world();
    intel.addItem("p1", { kind: "blocker", title: "Client sample" });
    const dependency = itemId("p1", "blocker", "Client sample");
    intel.addItem("p1", { kind: "commitment", title, dueDate: "2026-10-16", dependsOn: [dependency] });
    const watched = intel.focus().attentionPlan[0]!;
    expect(watched.reasons).toContain("blocked");
    expect(watched.nextCheckAt).toBe("2026-10-13T09:00:00.000Z");
    at(watched.nextCheckAt);
    expect(intel.focus().attention[0]?.kind).toBe("follow_up");
    intel.patchItem(dependency, { status: "done" });
    expect(intel.focus().attention).toEqual([]);
    expect(intel.focus().attentionPlan[0]?.nextCheckAt).toBe(watched.reviewBy);
    at(watched.reviewBy!);
    expect(intel.focus().attention[0]?.kind).toBe("due_soon");
  });

  it("one promise, two ideas: the paired DAVE phone can retrieve the passage, not the alert or PEW item projection", async () => {
    const w = world();
    w.addItem({ id: promise, recordingId: "100", text: title, quote, due: "2026-10-13" });
    for (const id of ["idea1", "idea2"]) w.addItem({ id, recordingId: "100", text: `Optional ${id}`, quote: `private ${id}`, strength: "tentative", due: "2026-10-01" });
    w.intel.reconcileSync();
    w.intel.reconcileSync();
    const { attention, attentionPlan } = await w.focus();
    expect(attention).toHaveLength(1);
    expect(Object.keys(attention[0]!).sort()).toEqual(["dueAt", "id", "kind", "nextCheckAt", "projectId", "projectName"]);
    expect(JSON.stringify({ attention, attentionPlan })).not.toMatch(/private|confidential|mi-|idea|Call 100|Someone|quote|spreadsheet/);
    const pew = await w.get("/api/meetings/items?caller=pew");
    expect(pew.promises.map((m: { strength: string }) => m.strength).sort()).toEqual(["firm", "tentative", "tentative"]);
    expect(JSON.stringify(pew)).not.toMatch(/private|quote|statusNote/);
    const key = randomRootKey(), room = roomId(key), device = newDeviceId(), id = newRequestId();
    const gateway = buildGateway({ app: w.app, origin: headers.origin, pairing: () => ({ key, room, claimedBy: device }), claim: () => { throw Error(); }, name: () => "test" });
    apps.unshift(gateway);
    const payload = sealRequest(key, { v: 1, t: "req", id, at: Date.now(), device, method: "GET", path: "/api/meetings/recordings/100" });
    const response = await gateway.inject({ method: "POST", url: RPC_PATH, headers: { [ROOM_HEADER]: room }, payload });
    expect(response.body).not.toContain(quote);
    const opened = openResponse(key, id, response.json());
    expect(opened).toMatchObject({ status: 200, body: { recordingId: "100", items: expect.arrayContaining([
      expect.objectContaining({ id: promise, speakerRole: "me", atSeconds: 5, quote, strength: "firm" }),
      expect.objectContaining({ id: "idea1", strength: "tentative", quote: "private idea1" }),
      expect.objectContaining({ id: "idea2", strength: "tentative", quote: "private idea2" }),
    ]) } });
    expect(opened?.body).not.toHaveProperty("transcript");
  });
});

it("remains query-only for focus and caller-less briefing, including stored promises without a project snapshot", async () => {
  const w = world();
  w.addItem({ id: promise, recordingId: "123", text: title, quote, due: "2026-10-12" });
  w.addItem({ id: "hidden", recordingId: "124", text: "Also deliver this week", due: "2026-10-11", project: "p2" });
  w.db.prepare("INSERT INTO project_overrides VALUES(?,0,1,?)").run("p2", start);
  w.state.scan = false;
  w.db.exec("PRAGMA query_only = ON");
  const f = await w.focus();
  expect(f.attention).toMatchObject([{ projectId: "p1", projectName: "Store", kind: "due_soon" }]);
  const b = await w.get("/api/intel/briefing");
  expect(b.attentionPlan).toEqual(f.attentionPlan);
  expect(b.attention).toEqual(f.attention);
});

it("keeps both projects' decision checks across polls and updates only the one the owner answers", async () => {
  const w = world();
  const second = "mi-bbbbbbbbbbbbbbbbbbbbbbbb";
  for (const [id, recordingId, project] of [[promise, "450", "p1"], [second, "451", "p2"]] as const) {
    w.addItem({ id, recordingId, project, text: title, quote, status: "looks_done" });
  }
  const first = await w.focus();
  expect(first.attention.map((a) => a.kind)).toEqual(["decision", "decision"]);
  expect(new Set(first.attention.map((a) => a.id)).size).toBe(2);
  expect(first.attention.map((a) => a.id)).toEqual(first.attention.map((a) => a.id).sort());
  const safe = JSON.stringify([first.attention, first.attentionPlan]);
  for (const privateValue of [title, quote, promise, second, "Call 450", "Someone"]) expect(safe).not.toContain(privateValue);
  w.at("2026-10-13T10:00:00.000Z");
  expect((await w.focus()).attention).toEqual(first.attention);
  w.meetings.setItemStatus(promise, { status: "open", source: "user", note: null }, "2026-10-13T10:00:00.000Z");
  const next = await w.focus();
  expect(next.attention).toEqual(first.attention.filter((a) => a.projectId === "p2"));
  expect(next.attentionPlan.find((a) => a.projectId === "p1")?.nextCheckAt).toBe("2026-10-20T10:00:00.000Z");
});

it("a revised due date retires the old check without re-anchoring the independent follow-up", async () => {
  const w = world();
  w.intel.addItem("p1", { kind: "commitment", title, dueDate: "2026-10-14" });
  const id = itemId("p1", "commitment", title);
  const original = (await w.focus()).attention[0]!;
  expect(original.kind).toBe("due_soon");
  w.at("2026-10-13T10:00:00.000Z");
  w.intel.patchItem(id, { dueDate: "2026-11-12" });
  const moved = await w.focus();
  expect(moved.attention).toEqual([]);
  expect(moved.attentionPlan[0]).toMatchObject({ id: original.id, reviewBy: "2026-11-10T00:00:00.000Z" });
  w.at("2026-10-17T10:00:00.000Z");
  expect((await w.focus()).attentionPlan).toEqual(moved.attentionPlan);
  w.intel.patchItem(id, { dueDate: null });
  const [undated] = (await w.focus()).attentionPlan;
  expect(undated?.nextCheckAt).toEqual(moved.attentionPlan[0]?.nextCheckAt);
  expect(undated).not.toHaveProperty("reviewBy");
  expect(undated).not.toHaveProperty("dueAt");
});
