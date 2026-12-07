import { afterEach, describe, expect, it } from "vitest";
import { createProposalService, proposalRevision, sanitize, type ObjectiveProposal } from "../src/intel/proposals.ts";
import { intelHarness } from "./intel-fixture.ts";

let h: ReturnType<typeof intelHarness> | undefined;
afterEach(() => { h?.close(); h = undefined; });

const QUOTE = "Honestly we need the invoice export working before the board meets in November, call me at jane@client.example";

/** Acme (/work/p1) and Billing (/work/p2): a firm promise that names both, a tentative idea and a human-only step. */
async function seeded() {
  h = intelHarness([{ id: "p1", name: "Acme" }, { id: "p2", name: "Billing" }]);
  h.addItem({ id: "mi-000000000000000000000001", recordingId: "1", kind: "commitment", text: "Build the invoice export in Acme using the Billing API", quote: QUOTE, due: "2026-10-20" });
  h.addItem({ id: "mi-000000000000000000000002", recordingId: "1", kind: "suggestion", role: "client", text: "Maybe add a dark mode someday", quote: "it would be cool to have a dark mode at some point", strength: "tentative" });
  h.addItem({ id: "mi-000000000000000000000003", recordingId: "1", kind: "commitment", text: "Schedule the training walkthrough with the client team", quote: "Let us book a walkthrough with my whole team next week", due: "2026-10-18" });
  await h.intel.reconcile();
  // The owner confirms the promises DAVE heard (basis: confirmed); the idea stays an idea.
  for (const p of h.intel.store.pendingProposals().filter((p) => p.kind === "new_commitment")) h.intel.resolveProposal(p.id, true, null);
  return createProposalService({ db: h!.db, intel: h.intel, now: () => new Date("2026-10-12T09:00:00.000Z") });
}
const leaks = (p: ObjectiveProposal) => JSON.stringify(p);

describe("objective proposals (dave.objective-proposal/v1)", () => {
  it("lists one executable multi-target proposal and non-executable ones, in the contract shape", async () => {
    const svc = await seeded();
    const list = svc.list();
    expect(list.schema).toBe("dave.objective-proposal-list/v1");
    const build = list.proposals.find((p) => p.title.includes("invoice export"))!;
    expect(build).toMatchObject({ schema: "dave.objective-proposal/v1", executable: true, basis: "confirmed" });
    expect(build.nonExecutableReason).toBeUndefined();
    expect(build.proposalId).toMatch(/^[a-f0-9]{16}$/);
    expect(build.revision).toMatch(/^[a-f0-9]{16}$/);
    expect(build.idempotencyKey).toBe(`dave:${build.proposalId}:${build.revision}`);
    expect(build.targets).toEqual([
      { path: "/work/p1", name: "Acme", daveProjectId: "p1", role: "primary" },
      { path: "/work/p2", name: "Billing", daveProjectId: "p2", role: "related" },
    ]);
    expect(build.acceptanceCriteria.map((c) => c.id)).toEqual(build.acceptanceCriteria.map((_, i) => `ac${i + 1}`));
    expect(build.acceptanceCriteria.length).toBeGreaterThan(0);
    expect(build.constraints).toMatchObject({ noDeploy: true, noMerge: true, noPush: true, noDependencyChanges: true, noExternalComms: true, noCredentialChanges: true });
    expect(build.context).toContain(`DAVE-Objective: ${build.proposalId}`);
    expect(build.context).toContain("DAVE-Items:");
    expect(build.context.length).toBeLessThanOrEqual(6000);
    expect(build.targetItemIds.length).toBeGreaterThan(0);
    expect(svc.get(build.proposalId)).toEqual(build);
    expect(svc.get("0000000000000000")).toBeNull();
    expect(svc.get("not-an-id")).toBeNull();

    const idea = list.proposals.find((p) => p.nonExecutableReason === "tentative")!;
    expect(idea).toMatchObject({ executable: false, targets: [{ daveProjectId: "p1", role: "primary" }] });
    const human = list.proposals.find((p) => p.title.toLowerCase().includes("walkthrough"))!;
    expect(human).toMatchObject({ executable: false, nonExecutableReason: "human_only" });
    expect(list.proposals.filter((p) => p.executable).every((p) => p.targets.length > 0 && !p.nonExecutableReason)).toBe(true);
  });

  it("never carries verbatim client quotes, e-mail addresses or links", async () => {
    const svc = await seeded();
    for (const p of svc.list().proposals) {
      const text = leaks(p);
      expect(text).not.toContain("board meets in November");
      expect(text).not.toContain("jane@client.example");
      expect(text).not.toContain("it would be cool to have a dark mode");
      expect(text).not.toContain("book a walkthrough with my whole team");
      expect(text).not.toMatch(/"quote"|https?:\/\//);
      for (const ref of p.sourceRefs) expect(Object.keys(ref).sort()).toEqual(expect.arrayContaining(["id", "kind", "label"]));
    }
    // The brief Pew used to read for delegation no longer quotes the client either.
    const id = svc.list().proposals.find((p) => p.executable)!.proposalId;
    const brief = h!.intel.brief(id)!;
    expect(brief).toContain(`DAVE-Objective: ${id}`);
    expect(brief).not.toContain("board meets in November");
    expect(brief).not.toContain("Context from the client");
  });

  it("sanitize redacts secrets, links, e-mails and any eight-word run of a private quote", () => {
    const out = sanitize("Use sk-abcdefghijklmnop1234 at https://x.example/a?b=1 or mail bob@corp.example; she said we need the invoice export working before the board", 1000, [QUOTE]);
    expect(out).not.toContain("sk-abcdefghijklmnop1234");
    expect(out).not.toContain("https://");
    expect(out).not.toContain("bob@corp.example");
    expect(out).not.toContain("invoice export working before the board");
    expect(sanitize("x".repeat(50), 10)).toHaveLength(10);
  });

  it("changes the revision (and idempotency key) whenever executable content changes, never otherwise", async () => {
    const svc = await seeded();
    const before = svc.list().proposals.find((p) => p.executable)!;
    expect(svc.get(before.proposalId)!.revision).toBe(before.revision);
    const base = { title: before.title, outcome: before.outcome, definitionOfDone: before.definitionOfDone, acceptanceCriteria: before.acceptanceCriteria,
      targets: before.targets, constraints: before.constraints, humanOnly: before.humanOnly, context: before.context };
    expect(proposalRevision(base)).toBe(before.revision);
    expect(proposalRevision({ ...base, acceptanceCriteria: [...base.acceptanceCriteria, { id: "acX", text: "more" }] })).not.toBe(before.revision);
    expect(proposalRevision({ ...base, targets: base.targets.slice(0, 1) })).not.toBe(before.revision);
    // A real edit in DAVE: new acceptance on the promise => new revision for the same proposal id.
    const item = h!.intel.store.items("p1").find((i) => before.targetItemIds.includes(i.id))!;
    h!.intel.patchItem(item.id, { acceptance: ["Exports a CSV per month"] });
    const after = svc.get(before.proposalId);
    expect(after?.proposalId).toBe(before.proposalId);
    expect(after?.revision).not.toBe(before.revision);
    expect(after?.idempotencyKey).toBe(`dave:${before.proposalId}:${after?.revision}`);
  });

  it("a closed promise is never executable", async () => {
    const svc = await seeded();
    const build = svc.list().proposals.find((p) => p.executable)!;
    const item = h!.intel.store.items("p1").find((i) => build.targetItemIds.includes(i.id))!;
    h!.intel.patchItem(item.id, { status: "done" });
    const now = svc.get(build.proposalId);
    expect(now === null || (now.executable === false && now.nonExecutableReason === "closed")).toBe(true);
  });

  it("resolves an objective id to its project and items, for Play evidence", async () => {
    const svc = await seeded();
    const build = svc.list().proposals.find((p) => p.executable)!;
    expect(svc.resolve(build.proposalId)).toEqual({ projectId: "p1", itemIds: build.targetItemIds });
    expect(svc.resolve("ffffffffffffffff")).toBeNull();
  });
});
