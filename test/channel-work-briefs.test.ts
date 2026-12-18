import { afterEach, describe, expect, it } from "vitest";
import type { MeetingDetail, MeetingItem } from "../src/meetings/types.ts";
import { CH, changeCount, fixture, P1, type Fixture } from "./channel-work-fixture.ts";

let f: Fixture | null = null;
afterEach(async () => { await f?.close(); f = null; });

const AT = "2026-12-18T10:00:00.000Z";
function meeting(id: string, title: string, items: [string, string, string][]): MeetingDetail {
  return {
    recordingId: id, title, createdAt: AT, startedAt: "2026-12-15T15:00:00.000Z", summary: { headline: title, overview: "Client walked through the export and review screens.", direction: [] },
    items: items.map(([iid, text, quote], n) => ({ id: iid, recordingId: id, kind: "suggestion", text, quote, atSeconds: 60 * n + 5, speaker: "Jen", speakerRole: "client" }) as unknown as MeetingItem),
  } as unknown as MeetingDetail;
}
async function seed(fx: Fixture) {
  const at = AT;
  fx.db.prepare("INSERT INTO channel_facts (id, channel_id, kind, subject_key, text, basis, private, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)")
    .run("cf-000000000000000000000001", CH, "risk", "k1", "Our margin on the export work is already gone", "owner", 1, at, at);
  await fx.post(`/api/channels/${CH}/commercials/terms`, { kind: "fee", text: "Phase 1 fixed fee", amountCents: 4_200_000, currency: "USD", basis: "documented" });
  const o = async (label: string, promise: string, basis = "agreed") => (await fx.post(`/api/channels/${CH}/outcomes`, { phaseId: P1, label, promise, basis })).json.phases[0];
  await o("§2.1", "Authorized analysts can open the agreed reporting period.");
  await o("§2.2", "The exported total agrees with the approved sample to the cent.");
  await o("§2.4", "Reviewers can approve a period with comments.");
  const view = await o("Dashboard", "Dashboard redesign", "proposed");
  const ids = Object.fromEntries(view.outcomes.map((x: { label: string; id: string }) => [x.label, x.id]));
  await fx.post(`/api/channels/${CH}/evidence`, { outcomeId: ids["§2.1"], kind: "demo", summary: "Access shown for agreed roles.", result: "pass", observedAt: "2026-12-10T10:00:00Z" });
  await fx.post(`/api/channels/${CH}/evidence`, { outcomeId: ids["§2.2"], kind: "test", summary: "Expected $84,210.00. Current export $84,162.00.", result: "fail", observedAt: "2026-12-12T10:00:00Z" });
  return ids as Record<string, string>;
}
const QUOTE = "honestly the totals have been wrong every single month since we started";
const ITEMS: [string, string, string][] = [
  ["i1", "Export total is $48 short of the sample", QUOTE], ["i2", "Totals off again in the March export", "march is off"], ["i3", "Analysts correct the export by hand", "we fix it by hand"],
  ["i4", "Export misses reversed entries", "reversals missing"], ["i5", "Export totals wrong (repeat)", "again the totals"], ["i6", "Reviewers cannot leave comments", "no comments"],
  ["i7", "Review step should offer a CSV option", "csv please"], ["i8", "Approvals lack a timestamp", "when was it approved"], ["i9", "Would love a dashboard", "dashboard!"],
  ["i10", "Access for viewers is wrong", "viewers"], ["i11", "Make the review screen blue", "blue"], ["i12", "Something about the thing", "hmm"],
];
const CLASSES: Record<string, [string, string]> = {
  c1: ["defect", "export-totals"], c2: ["defect", "export-totals"], c3: ["defect", "export-totals"], c4: ["defect", "export-totals"], c5: ["duplicate", "export-totals"],
  c6: ["missing_agreed", "review-workflow"], c7: ["missing_agreed", "review-workflow"], c8: ["missing_agreed", "review-workflow"], c9: ["new_workflow", "dashboard"],
  c10: ["already_passed", "access"], c11: ["different_experience", "review-look"], c12: ["unclear", "unclear"],
};
const SECTIONS = {
  whoBenefits: "Analysts preparing the monthly review.", success: "The export reconciles to the approved sample to the cent.", why: "Analysts stop correcting the report by hand.",
  works: ["Access restrictions for the agreed roles are demonstrated.", `Jen said "${QUOTE}"`, "Our margin on the export work is already gone"],
  remains: ["Investigate which records account for the $48.00 difference.", "Include reversed entries."],
  boundaries: ["Rebuilding the export pipeline was only discussed; it stays optional.", "Dashboard redesign.", "Bill the 42,000.00 fee after this."],
  dependencies: [{ text: "Replacement sample", party: "client" }, { text: "Investigation of the difference", party: "me" }],
  scenarios: ["Export March on the approved sample: total $84,210.00."], edgeCases: ["Boundary-date records"], decisions: ["If the client replaces the sample, confirm which governs."],
};
function consolidation(items: Record<string, [string, string]>, extra: Record<string, unknown>[] = [], lineage: Record<string, string> = {}) {
  return {
    items: [...Object.entries(items).map(([c, [classification, group]]) => ({ c, classification, group })), ...extra],
    groups: [
      { key: "export-totals", title: "Export reconciliation", brief: true, lineageId: lineage["export-totals"] ?? null, goal: "Let analysts export the approved period with totals that reconcile to the agreed sample to the cent.", sections: SECTIONS },
      { key: "review-workflow", title: "Review workflow", brief: true, goal: "Let reviewers approve a period with comments and a recorded time.", sections: { ...SECTIONS, works: [], remains: ["Comments on approval", "Approval timestamp"] } },
      { key: "dashboard", title: "Dashboard", brief: true, goal: "A dashboard", sections: SECTIONS },
    ],
  };
}

describe("feedback consolidation (A08, A09, A12, A20)", () => {
  it("produces the smallest set of briefs, never leaks, never duplicates, never revives", async () => {
    f = await fixture();
    await seed(f);
    f.meetings.set("rec-1", meeting("rec-1", "Review call, 15 Dec", ITEMS));
    f.replies.set("channel-feedback-consolidate", () => consolidation(CLASSES));
    const r = await f.post(`/api/channels/${CH}/feedback/consolidate`, { recordingIds: ["rec-1"], phaseId: P1 });
    expect(r.status).toBe(200);
    expect(r.json.interpreted).toBe(true);
    expect(r.json.items).toHaveLength(12);
    expect(r.json.briefs.map((b: { title: string }) => b.title)).toEqual(["Export reconciliation", "Review workflow"]);
    const prompt = f.calls[0]!.user;
    expect(prompt).not.toContain("margin");
    expect(prompt).not.toContain("42,000");
    const exportBrief = r.json.briefs[0];
    expect(exportBrief.prd).toContain("Client provides: Replacement sample");
    expect(exportBrief.prd).toContain("We provide: Investigation of the difference");
    expect(exportBrief.prd).toContain("only discussed; it stays optional");
    expect(exportBrief.prd).toContain("Draft brief. It does not authorize work");
    for (const banned of [QUOTE, "margin", "42,000"]) expect(exportBrief.prd).not.toContain(banned);
    expect(r.json.summary).toContain("Two briefs: Export reconciliation, Review workflow.");
    expect(r.json.summary).toContain("Left out");
    expect(r.json.summary).toContain("kept separately");
    const items = (await f.get(`/api/channels/${CH}/feedback`)).json.items;
    expect(items.filter((i: { briefLineageId: string | null }) => i.briefLineageId === exportBrief.lineageId)).toHaveLength(5);
    expect(items.find((i: { text: string }) => i.text.startsWith("Would love a dashboard")).briefLineageId).toBeNull();
    expect(items[0].refs[0]).toMatchObject({ kind: "meeting", ref: "rec-1", locator: "0:05", label: "Review call, 15 Dec" });

    // A12: re-running the same meeting changes nothing.
    const before = changeCount(f.db);
    const again = await f.post(`/api/channels/${CH}/feedback/consolidate`, { recordingIds: ["rec-1"] });
    expect(again.json.briefs).toEqual([]);
    expect(changeCount(f.db)).toBe(before);
    expect((await f.get(`/api/channels/${CH}/feedback`)).json.items).toHaveLength(12);

    // The owner declines the review brief; a later meeting cancels the CSV request (A20), adds a real export detail
    // and repeats a review request. The export brief gets a new version; the declined brief is not revived.
    const reviewBrief = r.json.briefs[1];
    expect((await f.patch(`/api/channels/${CH}/briefs/${reviewBrief.id}`, { status: "declined" })).json.status).toBe("declined");
    const csv = items.find((i: { text: string }) => i.text.startsWith("Review step should offer a CSV")).id;
    f.meetings.set("rec-2", meeting("rec-2", "Follow-up, 17 Dec", [["j1", "Drop the CSV option for the review step", "forget the csv"], ["j2", "Q2 export totals are also off", "q2 too"], ["j3", "Reviewers still cannot comment", "comments"]]));
    f.replies.set("channel-feedback-consolidate", () => ({
      items: [{ c: "c1", classification: "cancelled", group: "review-workflow", cancels: [csv] }, { c: "c2", classification: "defect", group: "export-totals" }, { c: "c3", classification: "missing_agreed", group: "review-workflow" }],
      groups: [
        { key: "export-totals", title: "Export reconciliation", brief: true, goal: "Totals reconcile for every agreed period.", sections: { ...SECTIONS, remains: [...SECTIONS.remains, "Q2 totals reconcile too."] } },
        { key: "review-workflow", title: "Review workflow", brief: true, goal: "x", sections: SECTIONS },
      ],
    }));
    const later = await f.post(`/api/channels/${CH}/feedback/consolidate`, { recordingIds: ["rec-2"] });
    expect(later.json.briefs).toHaveLength(1);
    expect(later.json.briefs[0]).toMatchObject({ lineageId: exportBrief.lineageId, version: 2 });
    expect(later.json.briefs[0].prd).toContain("Q2 totals reconcile too.");
    const after = (await f.get(`/api/channels/${CH}/feedback`)).json.items;
    expect(after.find((i: { id: string }) => i.id === csv).status).toBe("cancelled");
    expect(after.find((i: { text: string }) => i.text.startsWith("Drop the CSV")).classification).toBe("cancelled");
    const latest = (await f.get(`/api/channels/${CH}/briefs`)).json.briefs;
    expect(latest.map((b: { title: string; status: string; version: number }) => [b.title, b.status, b.version])).toEqual([["Export reconciliation", "draft", 2], ["Review workflow", "declined", 1]]);
    expect((await f.get(`/api/channels/${CH}/briefs?all=1`)).json.briefs.find((b: { id: string }) => b.id === exportBrief.id).status).toBe("superseded");

    // Re-running the later meeting revives nothing.
    const n = changeCount(f.db);
    expect((await f.post(`/api/channels/${CH}/feedback/consolidate`, { recordingIds: ["rec-2"] })).json.briefs).toEqual([]);
    expect(changeCount(f.db)).toBe(n);
    expect((await f.get(`/api/channels/${CH}/feedback`)).json.items.find((i: { id: string }) => i.id === csv).status).toBe("cancelled");
  });

  it("without the model saves comments unsorted, drafts no brief and never duplicates", async () => {
    f = await fixture();
    f.setConnected(false);
    const text = "- Totals are off\n- Reviewers cannot comment\n\n- Totals are off";
    const r = await f.post(`/api/channels/${CH}/feedback/consolidate`, { text });
    expect(r.json).toMatchObject({ interpreted: false, briefs: [] });
    expect(r.json.items.map((i: { classification: string; groupKey: string }) => [i.classification, i.groupKey])).toEqual([["unclear", "unsorted"], ["unclear", "unsorted"]]);
    expect(r.json.summary).toBe("ChatGPT isn't connected, so DAVE saved two comments unsorted and drafted no brief. Nothing was classified or assigned.");
    const again = await f.post(`/api/channels/${CH}/feedback/consolidate`, { text });
    expect(again.json.summary).toContain("nothing new was saved");
    expect((await f.get(`/api/channels/${CH}/feedback`)).json.items).toHaveLength(2);
    // Once connected, the unsorted comments are classified (not duplicated).
    f.setConnected(true);
    f.replies.set("channel-feedback-consolidate", () => ({ items: [{ c: "c1", classification: "defect", group: "totals" }, { c: "c2", classification: "new_workflow", group: "comments" }], groups: [] }));
    const later = await f.post(`/api/channels/${CH}/feedback/consolidate`, { text });
    expect(later.json.items.map((i: { classification: string }) => i.classification)).toEqual(["defect", "new_workflow"]);
    expect(later.json.summary).toContain("No new brief needed.");
    expect((await f.post(`/api/channels/${CH}/feedback/consolidate`, {})).status).toBe(400);
    expect((await f.post(`/api/channels/${CH}/feedback/consolidate`, { recordingIds: ["nope"] })).status).toBe(404);
  });
});

describe("briefs", () => {
  it("drafts deterministically without the model and never includes private facts or commercials", async () => {
    f = await fixture();
    await seed(f);
    f.setConnected(false);
    const r = await f.post(`/api/channels/${CH}/briefs`, { instruction: "Fix the export reconciliation. Keep access as is.", phaseId: P1 });
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ interpreted: false, version: 1, status: "draft", title: "Fix the export reconciliation", goal: "Fix the export reconciliation." });
    const prd = r.json.prd as string;
    for (const h of ["## Who benefits", "## What success looks like", "## Why it matters", "## What already works", "## What remains", "## Boundaries (outside this brief)", "## Dependencies", "## Acceptance scenarios", "## Edge cases", "## Unresolved decisions"]) expect(prd).toContain(h);
    expect(prd).toContain("$48.00 short");
    expect(prd).toContain("§2.1: Verified");
    expect(prd).toContain("Dashboard (proposed, not part of the agreed scope)");
    for (const banned of ["margin", "42,000", "fixed fee"]) expect(prd).not.toContain(banned);
    expect(r.json.lineageId).toBe(r.json.id);
  });

  it("revises in the same lineage, preserves owner edits and lists only new requirements once work is underway", async () => {
    f = await fixture();
    await seed(f);
    f.replies.set("channel-brief-draft", () => ({ title: "Export reconciliation", goal: "Totals reconcile to the cent.", sections: SECTIONS, outcomeIds: [], feedbackIds: [] }));
    const draft = (await f.post(`/api/channels/${CH}/briefs`, { instruction: "Brief for the export issue" })).json;
    expect(draft.interpreted).toBe(true);
    expect(f.calls[0]!.user).not.toContain("margin");
    expect(draft.prd).not.toContain("margin");
    expect(draft.prd).not.toContain(QUOTE);
    const edited = (await f.patch(`/api/channels/${CH}/briefs/${draft.id}`, { prd: `${draft.prd}\n- Owner: keep the March sample as the reference.\n` })).json;
    expect(edited.ownerEdited).toBe(true);
    expect((await f.patch(`/api/channels/${CH}/briefs/${draft.id}`, { status: "delegated" })).json.status).toBe("delegated");
    f.replies.set("channel-brief-revise", () => ({ title: "Export reconciliation", goal: "Changed goal", sections: { ...SECTIONS, remains: [...SECTIONS.remains, "Cover both codebases: importer and export service."] }, changeNote: "Folded in everything" }));
    const v2 = (await f.post(`/api/channels/${CH}/briefs/${draft.id}/revise`, { instruction: "It's one issue across two codebases. Fold it in and leave the redesign out." })).json;
    expect(f.calls.at(-1)!.system).toContain("owner's own edits");
    expect(v2).toMatchObject({ lineageId: draft.lineageId, version: 2, status: "delegated", ownerEdited: true, goal: "Totals reconcile to the cent." });
    expect(v2.prd).toContain("- Owner: keep the March sample as the reference.");
    expect(v2.changeNote).toBe("Work is underway. New or changed requirements only:\n- Cover both codebases: importer and export service.");
    expect((await f.get(`/api/channels/${CH}/briefs`)).json.briefs.map((b: { id: string }) => b.id)).toEqual([v2.id]);
    const all = (await f.get(`/api/channels/${CH}/briefs?all=1`)).json.briefs;
    expect(all.map((b: { version: number; status: string }) => [b.version, b.status])).toEqual([[1, "superseded"], [2, "delegated"]]);
    expect((await f.patch(`/api/channels/${CH}/briefs/${draft.id}`, { goal: "x" })).status).toBe(409);
    expect((await f.post(`/api/channels/${CH}/briefs/${draft.id}/revise`, { instruction: "x" })).status).toBe(409);
    expect((await f.patch(`/api/channels/${CH}/briefs/${v2.id}`, { status: "superseded" })).status).toBe(400);
    expect((await f.patch(`/api/channels/${CH}/briefs/${v2.id}`, { status: "done" })).status).toBe(400);

    f.setConnected(false);
    const v3 = (await f.post(`/api/channels/${CH}/briefs/${v2.id}/revise`, { instruction: "Also export Q2" })).json;
    expect(v3).toMatchObject({ version: 3, interpreted: false, changeNote: "Work is underway. New or changed requirements only:\n- Requested: Also export Q2" });
  });
});
