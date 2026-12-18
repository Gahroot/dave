import { describe, expect, it } from "vitest";
import type { Brief, ChannelCard, ChannelDetail, ChannelSource, Fact, Reminder } from "../src/channels/types.ts";
import {
  acceptanceLine, applyOrder, briefText, checkLine, clientSections, coverageCounts, effectChanges, filterCards, formatCents, groupsOf, lineages,
  moveInOrder, needsLine, ownerOrder, parseCents, picksToInput, recedes, remindersToCancel, defaultKeptReminders, rowState, sidebarChannels, sourceLink,
  stageLine, togglePick, whyFor, isUpcoming,
} from "../src/ui/channels-model.ts";
import { errorMessage } from "../src/ui/channels-api.ts";
import { NO_FILTERS } from "../src/ui/navigation.ts";

const NOW = new Date("2026-12-18T10:00:00Z");
const hex = (n: number) => n.toString(16).padStart(24, "0");
function card(n: number, over: Partial<ChannelCard> = {}, channel: Partial<ChannelCard["channel"]> = {}): ChannelCard {
  return {
    channel: { id: `ch-${hex(n)}`, name: `Channel ${n}`, client: null, kind: "client", purpose: null, group: null, position: n, pinned: false, state: "active",
      pausedAt: null, archivedAt: null, createdAt: NOW.toISOString(), updatedAt: NOW.toISOString(), lastViewedAt: null, ...channel },
    objective: null, phaseName: null, stage: null, standing: null, needsMe: null, acceptance: null, quiet: false, check: "checked", checkDetail: null,
    changedSinceViewed: false, awaiting: [], nextDate: null, ...over,
  };
}

describe("portfolio rows", () => {
  it("keeps 'could not check' visibly different from quiet", () => {
    const quiet = card(1, { quiet: true });
    const unchecked = card(2, { quiet: true, check: "unchecked", checkDetail: "The repository folder is missing." });
    const partial = card(3, { quiet: true, check: "partial", checkDetail: "Schedule B could not be read." });
    expect(rowState(quiet)).toBe("quiet");
    expect(rowState(unchecked)).toBe("unchecked");
    expect(rowState(partial)).toBe("partial");
    expect(recedes(quiet)).toBe(true);
    expect(recedes(unchecked)).toBe(false);
    expect(recedes(partial)).toBe(false);
    expect(checkLine(quiet)).toBeNull();
    expect(checkLine(unchecked)).toBe("DAVE could not check this channel: The repository folder is missing.");
    expect(needsLine(quiet)).toBe("Nothing right now.");
    expect(needsLine(unchecked)).toBe("Unknown until DAVE can check it.");
    expect(needsLine(card(4, { needsMe: "Resolve the export discrepancy" }))).toBe("Resolve the export discrepancy");
    expect(rowState(card(5, { needsMe: "x", quiet: false }))).toBe("needs");
    expect(recedes(card(6, {}, { state: "paused" }))).toBe(true);
  });
  it("labels stage and acceptance progress", () => {
    expect(stageLine(card(1, { phaseName: "Phase 1", stage: "acceptance" }))).toBe("Phase 1 · Acceptance");
    expect(stageLine(card(1, { phaseName: "Acceptance", stage: "acceptance" }))).toBe("Acceptance");
    expect(stageLine(card(1))).toBeNull();
    const count = { phaseId: "cp-1", phaseName: "Phase 1", agreed: 3, verified: 2, failing: 1, unverified: 0, accepted: 0, deferred: 0, qualifier: null, summary: "Two of three verified." };
    expect(acceptanceLine(count)).toBe("Phase 1: 2 of 3 verified, 1 failing");
    expect(acceptanceLine(null)).toBeNull();
    expect(acceptanceLine({ ...count, agreed: 0, verified: 0, failing: 0, summary: "No agreed outcomes yet." })).toBe("No agreed outcomes yet.");
  });
});

describe("filters and order", () => {
  const cards = [
    card(0, { needsMe: "Decide", stage: "acceptance", nextDate: { at: "2026-12-19T09:00:00Z", text: "Review" } }, { group: "Clients" }),
    card(1, { awaiting: ["client"], stage: "delivery" }, { group: "Clients" }),
    card(2, { quiet: true, stage: "internal" }, { group: "Products", pinned: true, position: 5 }),
    card(3, { nextDate: { at: "2027-03-01T00:00:00Z", text: "Renewal" } }),
  ];
  it("filters client-side without changing the order", () => {
    const ids = (f: Partial<typeof NO_FILTERS>) => filterCards(ownerOrder(cards), { ...NO_FILTERS, ...f }, NOW).map(c => c.channel.name);
    expect(ids({})).toEqual(["Channel 2", "Channel 0", "Channel 1", "Channel 3"]);
    expect(ids({ group: "Clients" })).toEqual(["Channel 0", "Channel 1"]);
    expect(ids({ stage: "delivery" })).toEqual(["Channel 1"]);
    expect(ids({ needsMe: true })).toEqual(["Channel 0"]);
    expect(ids({ waitingOnClient: true })).toEqual(["Channel 1"]);
    expect(ids({ upcoming: true })).toEqual(["Channel 0"]);
    expect(ids({ archived: true })).toEqual([]);
  });
  it("puts pinned channels first, then the owner's position, never activity", () => {
    expect(ownerOrder(cards).map(c => c.channel.name)).toEqual(["Channel 2", "Channel 0", "Channel 1", "Channel 3"]);
    expect(sidebarChannels(cards)[0]).toEqual({ id: `ch-${hex(2)}`, name: "Channel 2", pinned: true, paused: false });
    expect(groupsOf(cards, ["Later"])).toEqual(["Products", "Clients", "Later"]);
  });
  it("moves within the pinned or unpinned block only", () => {
    expect(moveInOrder(cards, `ch-${hex(1)}`, -1)).toEqual([`ch-${hex(2)}`, `ch-${hex(1)}`, `ch-${hex(0)}`, `ch-${hex(3)}`]);
    expect(moveInOrder(cards, `ch-${hex(0)}`, -1)).toBeNull();
    expect(moveInOrder(cards, `ch-${hex(3)}`, 1)).toBeNull();
    expect(moveInOrder(cards, "ch-missing", 1)).toBeNull();
    const ids = moveInOrder(cards, `ch-${hex(0)}`, 1)!;
    expect(applyOrder(cards, ids).map(c => c.channel.name)).toEqual(["Channel 2", "Channel 1", "Channel 0", "Channel 3"]);
  });
  it("treats only the next two weeks as upcoming", () => {
    expect(isUpcoming("2026-12-18T15:00:00Z", NOW)).toBe(true);
    expect(isUpcoming("2027-01-10T00:00:00Z", NOW)).toBe(false);
    expect(isUpcoming("2026-12-01T00:00:00Z", NOW)).toBe(false);
    expect(isUpcoming("not a date", NOW)).toBe(false);
  });
});

describe("pause, sources and why", () => {
  const reminder = (id: string, state: Reminder["state"]): Reminder => ({ id, channelId: "ch", kind: "remind", text: id, factId: null, dueAt: null, untilText: null, unlessText: null, state, createdAt: "", acknowledgedAt: null });
  it("keeps every active reminder unless the owner unticks it", () => {
    const list = [reminder("a", "active"), reminder("b", "active"), reminder("c", "done")];
    expect(defaultKeptReminders(list)).toEqual(["a", "b"]);
    expect(remindersToCancel(list, ["a"])).toEqual(["b"]);
  });
  const source = (id: string, over: Partial<ChannelSource> = {}): ChannelSource => ({ id, channelId: "ch", kind: "document", ref: "doc1", label: "Signed scope", role: "primary", roleNote: null, state: "readable", stateDetail: null, checkedAt: null, addedAt: "", removedAt: null, ...over });
  it("counts coverage of active sources only", () => {
    const counts = coverageCounts([source("a"), source("b", { state: "unavailable" }), source("c", { state: "readable", removedAt: "x" })]);
    expect(counts).toMatchObject({ readable: 1, unavailable: 1, partial: 0 });
    expect(sourceLink({ kind: "meeting", ref: "123" })).toBe("#library?section=meetings&rec=123");
    expect(sourceLink({ kind: "meeting", ref: "../x" })).toBeNull();
    expect(sourceLink({ kind: "project", ref: "p1" })).toBeNull();
  });
  it("toggles catalog picks with a default role and trims notes", () => {
    let picks = togglePick([], { kind: "project", ref: "p1", label: "Importer" });
    expect(picks).toEqual([{ kind: "project", ref: "p1", label: "Importer", role: "primary", roleNote: "" }]);
    picks = [{ ...picks[0]!, role: "comparison", roleNote: "  old importer  " }];
    expect(picksToInput(picks)).toEqual([{ kind: "project", ref: "p1", label: "Importer", role: "comparison", roleNote: "old importer" }]);
    expect(togglePick(picks, { kind: "project", ref: "p1", label: "Importer" })).toEqual([]);
  });
  it("explains a line through its facts and sources", () => {
    const fact = { id: "cf-1", kind: "date", basis: "owner", refs: [{ kind: "owner", ref: "ce-1", locator: null, label: "You, by voice, 14 Dec", at: "2026-12-14T10:00:00Z", link: null }], text: "Call moved to Thursday" } as unknown as Fact;
    const detail = { channel: { id: "ch-x" }, facts: [fact], sources: [source("cs-1")] } as unknown as ChannelDetail;
    const items = whyFor({ refs: ["cf-1", "cs-1", "co-9", "cf-1"] }, detail);
    expect(items.map(i => i.label)).toEqual(["You, by voice, 14 Dec", "Signed scope", "Acceptance outcome"]);
    expect(items[0]!.detail).toBe("2026-12-14");
    expect(items[2]!.link).toBe("#channel/ch-x?view=acceptance");
  });
});

describe("client, work and commercials", () => {
  const fact = (id: string, kind: Fact["kind"], status: Fact["status"] = "current") => ({ id, kind, status, text: id }) as Fact;
  it("sorts facts into client-intelligence sections", () => {
    const sections = clientSections([fact("o", "objective"), fact("s", "stakeholder"), fact("i", "idea"), fact("d", "direction", "future_phase"), fact("x", "objective", "dismissed")]);
    const by = Object.fromEntries(sections.map(s => [s.id, s.facts.map(f => f.id)]));
    expect(by).toMatchObject({ objective: ["o"], stakeholders: ["s"], ideas: ["i", "d"] });
  });
  it("groups brief versions by lineage, newest first", () => {
    const b = (id: string, lineageId: string, version: number, updatedAt: string) => ({ id, lineageId, version, updatedAt, title: id, goal: "Goal", prd: "## PRD" }) as Brief;
    const l = lineages([b("a1", "a", 1, "2026-12-01"), b("a2", "a", 2, "2026-12-10"), b("c1", "c", 1, "2026-12-05")]);
    expect(l.map(x => x.latest.id)).toEqual(["a2", "c1"]);
    expect(l[0]!.older.map(x => x.id)).toEqual(["a1"]);
    expect(briefText(b("t", "t", 1, ""))).toBe("# t\n\n## Goal\n\nGoal\n\n## PRD\n");
  });
  it("keeps money in integer cents", () => {
    expect(parseCents("12,500.5")).toBe(1_250_050);
    expect(parseCents("$1250")).toBe(125_000);
    expect(parseCents("0.07")).toBe(7);
    expect(parseCents("")).toBeNull();
    expect(parseCents("12.345")).toBeNull();
    expect(parseCents("abc")).toBeNull();
    expect(formatCents(null, "USD")).toBe("Amount not recorded");
    expect(formatCents(125_000, "USD")).toContain("1,250");
  });
  it("lists an update's changes for undo", () => {
    const changes = [{ id: "cc-1", summary: "Moved the review to Thursday", undoable: true, undoneAt: null }, { id: "cc-2", summary: "Noted", undoable: false, undoneAt: "x" }] as ChannelDetail["changes"];
    expect(effectChanges(["cc-1", "cc-2", "cc-3"], changes)).toEqual([
      { id: "cc-1", summary: "Moved the review to Thursday", undoable: true, undone: false },
      { id: "cc-2", summary: "Noted", undoable: false, undone: true },
      { id: "cc-3", summary: "A change from this update", undoable: true, undone: false },
    ]);
  });
  it("explains API errors in plain words", () => {
    expect(errorMessage(503, null)).toMatch(/model is unavailable/);
    expect(errorMessage(409, null)).toMatch(/Reload/);
    expect(errorMessage(400, "Name is required.")).toBe("Name is required.");
  });
});
