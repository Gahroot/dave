import { describe, expect, it } from "vitest";
import type { MeetingItem } from "../src/meetings/types.ts";
import type { IntelItem, Proposal, Provenance } from "../src/intel/types.ts";
import { closableIntelItem, linkedIntelItems, linkedProposals } from "../src/triage/links.ts";

const NOW = new Date("2026-10-18T09:00:00.000Z");
const SECRET = "SENTINEL-QUOTE-xyz";
const daysAgo = (d: number) => new Date(NOW.getTime() - d * 86_400_000).toISOString();

function mi(over: Partial<MeetingItem> & { id: string }): MeetingItem {
  return {
    recordingId: "100", kind: "commitment", text: `Text ${over.id}`, quote: SECRET, atSeconds: 5, speaker: "Me", speakerRole: "me",
    projectId: "p1", projectName: "Acme", projectSource: "user", duePhrase: null, dueDate: null, feature: null, status: "open",
    suggestedStatus: null, statusSource: "model", statusNote: null, statusChangedAt: null, edited: false, agentRunId: null, strength: "firm", strengthSource: null, deliverable: null,
    createdAt: daysAgo(40), updatedAt: daysAgo(40), meetingTitle: "Acme weekly", meetingAt: daysAgo(40), meetingUrl: null, companies: [], ...over,
  };
}
const mprov = (id: string, at = daysAgo(40)): Provenance => ({ sourceKind: "meeting", sourceId: id, label: `Acme weekly, ${at.slice(0, 10)}`, quote: SECRET, observedAt: at, confidence: "medium", link: null });
function intelItem(over: Partial<IntelItem> & { id: string }): IntelItem {
  return {
    projectId: "p1", kind: "commitment", title: "t", detail: null, basis: "inferred", status: "open", evidenceState: "unknown",
    readinessTarget: null, readinessReached: null, owner: "me", dueDate: null, acceptance: [], dependsOn: [], locked: false, provenance: [],
    lastSupportedAt: daysAgo(40), createdAt: daysAgo(40), updatedAt: daysAgo(40), lane: null, goal: null, verifiedAt: null, sentAt: null, reopenCount: 0, ...over,
  };
}
function proposal(over: Partial<Proposal> & { id: string }): Proposal {
  return {
    projectId: "p1", projectName: "Acme", kind: "mark_obsolete", material: true, summary: `Decide ${over.id}`, detail: null, itemId: null,
    patch: {}, provenance: [], status: "pending", createdAt: daysAgo(10), resolvedAt: null, ...over,
  };
}

describe("links", () => {
  const items = [
    intelItem({ id: "one", provenance: [mprov("a")] }),
    intelItem({ id: "two", provenance: [mprov("a"), mprov("b")] }),
    intelItem({ id: "lock", locked: true, provenance: [mprov("a")] }),
    intelItem({ id: "human", provenance: [mprov("a"), { ...mprov("a"), sourceKind: "human", sourceId: null }] }),
    intelItem({ id: "plan", provenance: [mprov("a"), { ...mprov("a"), sourceKind: "delivery-plan", sourceId: "ms1" }] }),
    intelItem({ id: "done", status: "done", provenance: [mprov("a")] }),
  ];
  it("links and decides what can close", () => {
    expect(linkedIntelItems(items, "a").map((i) => i.id)).toEqual(["one", "two", "lock", "human", "plan", "done"]);
    const closed = new Set(["a"]);
    expect(items.filter((i) => closableIntelItem(i, closed)).map((i) => i.id)).toEqual(["one"]);
    expect(items.filter((i) => closableIntelItem(i, new Set(["a", "b"]))).map((i) => i.id)).toEqual(["one", "two"]);
    const pend = [proposal({ id: "p1x", itemId: "two" }), proposal({ id: "p2x", provenance: [mprov("a")] }), proposal({ id: "p3x", itemId: "zzz" })];
    expect(linkedProposals(pend, ["two"], ["a"]).map((p) => p.id)).toEqual(["p1x", "p2x"]);
  });
});
