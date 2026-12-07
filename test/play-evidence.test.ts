import { afterEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { sourcePaths } from "../src/shared/paths.ts";
import { createWorkService } from "../src/work/service.ts";
import { readWorkEvidence } from "../src/work/store.ts";
import { createProposalService } from "../src/intel/proposals.ts";
import { parsePlayEvidence } from "../src/work/play-evidence.ts";
import { intelHarness } from "./intel-fixture.ts";
import { assistantRow, initRepo, runFinished, sessionHeader, userRow, workRoot, writeSession } from "./work-fixtures.ts";

const cleanups: (() => void)[] = [];
afterEach(() => { for (const c of cleanups.splice(0)) c(); });
const PROMISE = "mi-0000000000000000000000a1";

async function setup(opts: { inactive?: boolean } = {}) {
  const root = workRoot();
  const paths = sourcePaths(path.join(root, "home"), path.join(root, "app"));
  const repo = path.join(paths.home, "code", "acme");
  initRepo(repo);
  let clock = new Date("2026-10-12T09:00:00.000Z");
  const holder: { h?: ReturnType<typeof intelHarness> } = {};
  const h = intelHarness([{ id: "p1", name: "Acme" }], { workEvidence: (id) => (holder.h ? readWorkEvidence(holder.h.db, id, clock) : []) });
  holder.h = h;
  h.addItem({ id: PROMISE, recordingId: "1", kind: "commitment", text: "Build the CSV export of bookings", quote: "We really need the CSV export before the audit", due: "2026-10-30" });
  await h.intel.reconcile();
  for (const p of h.intel.store.pendingProposals().filter((p) => p.kind === "new_commitment")) h.intel.resolveProposal(p.id, true, null);
  const proposals = createProposalService({ db: h.db, intel: h.intel });
  const proposal = proposals.list().proposals.find((p) => p.executable)!;
  const acme = [{ id: "p1", name: "Acme", path: repo }];
  // inactive: the project dropped out of the active tier (only known), as quiet repos Play works on do.
  const work = createWorkService({ db: h.db, paths, intel: h.intel, projects: () => (opts.inactive ? [] : acme), knownProjects: () => acme, now: () => clock, resolveObjective: (id) => proposals.resolve(id) });
  cleanups.push(() => { work.close(); h.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const writeEvidence = (state: string, extra: object = {}) => {
    fs.mkdirSync(paths.ezcoder.playEvidence, { recursive: true });
    fs.writeFileSync(path.join(paths.ezcoder.playEvidence, "po_01testobjective.json"), JSON.stringify({
      schema: "play.evidence/v1", objectiveId: "po_01testobjective", source: { system: "dave", proposalId: proposal.proposalId, revision: proposal.revision }, state,
      updatedAt: clock.toISOString(),
      jobs: [{ jobId: "pj_01testjob", project: repo, state: state === "running" ? "running" : "completed", worktree: path.join(paths.home, ".ezcoder", "worktrees", "acme", "ez-1"), branch: "play/01test/export",
        baseCommit: "a".repeat(40), headCommit: "b".repeat(40), commits: [{ sha: "b".repeat(40), subject: "Add CSV export" }], changedFiles: ["src/export.ts"],
        checks: [{ name: "npm test", exitCode: 0, observed: true }], criteria: [{ id: "ac1", status: "claimed_pass", note: "export works" }], risks: [], blockers: [] }],
      ...extra,
    }));
  };
  return { h, work, paths, repo, proposal, writeEvidence, tick: (iso: string) => { clock = new Date(iso); h.setNow(iso); } };
}
const promise = (h: ReturnType<typeof intelHarness>) => h.meetings.item(PROMISE)!;
const item = (h: ReturnType<typeof intelHarness>, ids: string[]) => h.intel.store.items("p1").find((i) => ids.includes(i.id))!;
/**
 * What the evidence did to the promise: a confirmed promise is locked, so DAVE proposes "implementation observed" for
 * the owner instead of applying it. Either way the furthest it can go is implementation_observed, never done/verified.
 */
function observed(h: ReturnType<typeof intelHarness>, ids: string[]): string {
  const it = item(h, ids);
  if (it.evidenceState === "implementation_observed") return "applied";
  const p = h.intel.store.pendingProposals().find((p) => p.kind === "mark_complete" && p.itemId === it.id);
  if (!p) return "none";
  expect(p.patch).toEqual({ op: "update_item", itemId: it.id, fields: { evidenceState: "implementation_observed" } });
  return "proposed";
}

describe("EZ Coder Play evidence intake (read-only)", () => {
  it("parses play.evidence/v1 strictly and drops anything else", () => {
    expect(parsePlayEvidence({ schema: "play.evidence/v2", objectiveId: "po_x1234", state: "completed", updatedAt: "2026-10-12T09:00:00Z", jobs: [] })).toBeNull();
    expect(parsePlayEvidence({ schema: "play.evidence/v1", objectiveId: "../etc", state: "completed", updatedAt: "2026-10-12T09:00:00Z", jobs: [] })).toBeNull();
    const e = parsePlayEvidence({ schema: "play.evidence/v1", objectiveId: "po_x1234", state: "completed", updatedAt: "2026-10-12T09:00:00Z", source: { system: "dave", proposalId: "zz" },
      jobs: [{ jobId: "pj_y1234", project: "relative/path", state: "completed" }, { jobId: "pj_z1234", project: "/abs", state: "bogus" }], token: "secret" });
    expect(e).toMatchObject({ objectiveId: "po_x1234", proposalId: null, jobs: [] });
    expect(JSON.stringify(e)).not.toContain("secret");
  });

  it("running work is shown but moves nothing", async () => {
    const { h, work, writeEvidence, proposal } = await setup();
    writeEvidence("running");
    expect(await work.poll()).toMatchObject({ events: 0 });
    expect(observed(h, proposal.targetItemIds)).toBe("none");
    expect((await work.playWork()).map((o) => o.state)).toEqual(["running"]);
  });

  it("completed work moves the promise only to implementation_observed and offers 'Looks done?', never closing it", async () => {
    const { h, work, writeEvidence, proposal } = await setup();
    writeEvidence("completed");
    const first = await work.poll();
    expect(first.events).toBe(1);
    expect(observed(h, proposal.targetItemIds)).toBe("proposed");
    const it1 = item(h, proposal.targetItemIds);
    expect(it1.status).not.toBe("done");
    expect(it1.evidenceState).not.toBe("verified");
    expect(promise(h)).toMatchObject({ status: "looks_done", suggestedStatus: "done", statusSource: "evidence" });
    expect(work.events({})[0]).toMatchObject({ source: "ezcoder", ref: "play:po_01testobjective:completed", objectiveId: proposal.proposalId });
    // Re-polling the same file is a no-op.
    expect((await work.poll()).events).toBe(0);
    // The owner says "Not yet": the same evidence never asks again.
    h.meetings.resolveSuggestion(PROMISE, "not_yet", "2026-10-12T10:00:00.000Z");
    expect(promise(h).status).toBe("open");
    // Operator verification in Play asks again, but still does not close the promise.
    writeEvidence("verified", { verifiedBy: { via: "phone", at: "2026-10-12T11:00:00.000Z" } });
    await work.poll();
    expect(promise(h).status).toBe("looks_done");
    expect(promise(h).status).not.toBe("done");
    expect(item(h, proposal.targetItemIds).status).not.toBe("done");
  });

  it("observes Play work on a project outside the active tier (known, not scanned)", async () => {
    const { h, work, writeEvidence, proposal } = await setup({ inactive: true });
    writeEvidence("completed");
    expect((await work.poll()).events).toBe(1);
    expect(observed(h, proposal.targetItemIds)).toBe("proposed");
    expect(promise(h)).toMatchObject({ status: "looks_done", statusSource: "evidence" });
  });

  it("links Play coder sessions by their DAVE markers", async () => {
    const { h, work, paths, repo, proposal } = await setup();
    writeSession(paths.ezcoder.playSessions, "Users_x_acme", "2026-10-12T08-00-00_s9.jsonl", [
      sessionHeader("s9", repo), userRow(`Job text\n\nDAVE-Objective: ${proposal.proposalId}\nDAVE-Items: ${proposal.targetItemIds.join(",")}`),
      assistantRow("Done."), runFinished(1, "completed", "2026-10-12T08:30:00.000Z"),
    ]);
    expect((await work.poll()).events).toBe(1);
    expect(work.events({})[0]).toMatchObject({ ref: "play-session:s9:1", link: "explicit" });
    expect(observed(h, proposal.targetItemIds)).toBe("proposed");
    expect(promise(h).status).not.toBe("done");
  });
});

import { createNextService } from "../src/intel/next.ts";
import { fakeLedger } from "./intel-prepare-fixture.ts";

describe("prepared 'review delivery / close promise' from Play evidence", () => {
  async function withNext() {
    const s = await setup();
    const done: string[] = [];
    const meetings = {
      items: (f: Parameters<typeof s.h.meetings.items>[0]) => s.h.meetings.items(f),
      setItemStatus: (id: string, action: unknown) => {
        done.push(`${id}:${String(action)}`);
        s.h.meetings.setItemStatus(id, { status: "done", source: "user", note: null }, "2026-10-12T12:00:00.000Z");
        return s.h.meetings.item(id)!;
      },
    };
    const next = createNextService({ db: s.h.db, intel: s.h.intel, meetings, work: { progress: () => [] }, ledger: fakeLedger().ledger,
      now: () => new Date("2026-10-12T09:30:00.000Z"), play: () => s.work.playSnapshot() });
    return { ...s, next, done };
  }
  const review = (n: ReturnType<typeof createNextService>) => n.next().queue.find((a) => a.title.startsWith("Review delivery"));

  it("offers nothing while Play work is still running", async () => {
    const { work, next, writeEvidence } = await withNext();
    writeEvidence("running");
    await work.poll();
    expect(review(next)).toBeUndefined();
  });

  it("offers review first and closing only as an explicit second step; never closes by itself", async () => {
    const { h, work, next, writeEvidence, proposal, done } = await withNext();
    writeEvidence("completed");
    await work.poll();
    const a = review(next)!;
    expect(a).toMatchObject({ kind: "verify", effort: "review_then_tap", objectiveId: proposal.proposalId, primary: { label: "Review delivery", op: { op: "copy" } },
      uncertain: "Completion is claimed by EZ Coder Play, not verified" });
    expect(a.secondary[0]).toEqual({ label: "Close promise", op: { op: "mark_promise_done", meetingItemId: PROMISE } });
    expect(a.secondary.map((x) => x.op.op)).toEqual(["mark_promise_done", "skip", "defer"]);
    expect(a.draft?.text).toContain("ac1: claimed pass");
    expect(a.draft?.text).toContain("observed check npm test: exit 0");
    expect(a.draft?.text).not.toContain("before the audit");
    // Preparing and reviewing change nothing.
    next.next();
    expect(next.act(a.id, { op: "copy" }).summary).toContain("ready to copy");
    expect(promise(h).status).toBe("looks_done");
    expect(done).toEqual([]);
    // Only the owner's explicit step closes it.
    expect(() => next.act(a.id, { op: "hand_to_ezcoder" })).toThrow();
    next.act(review(next)!.id, { op: "mark_promise_done" });
    expect(done).toEqual([`${PROMISE}:done`]);
    expect(promise(h).status).toBe("done");
    expect(review(next)).toBeUndefined();
  });

  it("operator verification in Play still needs the owner's close in DAVE", async () => {
    const { h, work, next, writeEvidence } = await withNext();
    writeEvidence("verified", { verifiedBy: { via: "phone", at: "2026-10-12T09:10:00.000Z" } });
    await work.poll();
    const a = review(next)!;
    expect(a.whyNow).toContain("still open in DAVE");
    expect(a.uncertain).toBeNull();
    expect(promise(h).status).not.toBe("done");
  });
});
