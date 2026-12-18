import { describe, expect, it } from "vitest";
import type { MeetingItem, MeetingsState, SyncRun } from "../src/meetings/types.ts";
import { IDEA_KIND_LABELS, connectionSummary, groupPromises, promiseGroup, runSummary, shortDay, timestamp } from "../src/ui/meetings-model.ts";

const NOW = new Date(2026, 8, 30, 12, 0, 0);
const item = (over: Partial<MeetingItem>): MeetingItem => ({
  id: "mi-1", recordingId: "1", kind: "commitment", text: "t", quote: "q", atSeconds: 0, speaker: "Dave", speakerRole: "me",
  projectId: "p1", projectName: "Acme", projectSource: "model", duePhrase: null, dueDate: null, feature: null, status: "open",
  suggestedStatus: null, statusSource: "model", statusNote: null, statusChangedAt: null, edited: false, agentRunId: null, strength: "firm", strengthSource: null, deliverable: null,
  createdAt: "", updatedAt: "", meetingTitle: "Weekly", meetingAt: "2026-09-28T16:00:00.000Z", meetingUrl: null, companies: [], ...over,
});

describe("meetings page model", () => {
  it("shows a date-only due date as that local day, not the UTC-midnight day before", () => {
    expect(shortDay("2026-10-21")).toBe(new Date(2026, 9, 21).toLocaleDateString([], { month: "short", day: "numeric" }));
    expect(shortDay("not a date")).toBe("");
  });

  it("never labels an idea as a promise or an agreed decision", () => {
    for (const label of Object.values(IDEA_KIND_LABELS)) expect(label).not.toMatch(/promise|decision/i);
  });

  it.each([
    [{ dueDate: "2026-09-29" }, "overdue"],
    [{ dueDate: "2026-09-30" }, "due_soon"],
    [{ dueDate: "2026-10-02" }, "due_soon"],
    [{ dueDate: "2026-10-03" }, "open"],
    [{ dueDate: null }, "open"],
    [{ dueDate: "2026-09-01", status: "looks_done" as const }, "looks_done"],
  ])("groups %j as %s", (over, group) => {
    expect(promiseGroup(item(over), NOW)).toBe(group);
  });

  it("orders groups and sorts by due date, then newest meeting", () => {
    const groups = groupPromises([
      item({ id: "a", dueDate: "2026-10-20" }),
      item({ id: "b", dueDate: "2026-09-01" }),
      item({ id: "c", dueDate: null, meetingAt: "2026-09-29T00:00:00.000Z" }),
      item({ id: "d", status: "looks_done" }),
      item({ id: "e", dueDate: "2026-10-05" }),
    ], NOW);
    expect(groups.map(g => [g.id, g.items.map(i => i.id)])).toEqual([
      ["overdue", ["b"]],
      ["open", ["e", "a", "c"]],
      ["looks_done", ["d"]],
    ]);
  });

  it("formats timestamps like a video player", () => {
    expect(timestamp(95)).toBe("1:35");
    expect(timestamp(3723)).toBe("1:02:03");
    expect(timestamp(-5)).toBe("0:00");
  });

  it("summarizes a sync run in plain words", () => {
    const run = (over: Partial<SyncRun>): SyncRun => ({ id: 1, trigger: "schedule", outcome: "ok", stats: {}, error: null, startedAt: "", finishedAt: "", ...over });
    expect(runSummary(run({ stats: { added: 2, transcripts: 1, skipped: 1 } }))).toBe("Finished: 2 new, 1 transcript, 1 skipped");
    expect(runSummary(run({}))).toBe("Finished: nothing new");
    expect(runSummary(run({ outcome: "error", error: "Could not reach Fathom" }))).toBe("Failed. Could not reach Fathom");
  });

  it("describes the connection state the owner is in", () => {
    const base: MeetingsState = {
      key: { saved: true, state: "valid", storageError: false },
      settings: { fathomEmail: "dave@studio.dev", nameAliases: [], historyDays: 30, paused: false, ignoreWords: [], autoExtract: false, consentVersion: null, consentAt: null, connectedAt: "2026-09-30T00:00:00.000Z", updatedAt: "" },
      sync: { keyState: "valid", lastSuccessAt: null, backoffUntil: null, failures: 0, lastError: null, lastRunAt: null, followupAt: null, running: false, intervalMs: 300000 },
      runs: [],
      analysis: { disclosure: { title: "", sections: [], notes: [], version: "v" }, on: false, consentOutdated: false, openAIConnected: false, running: null, queued: [] },
    };
    expect(connectionSummary(base)).toBe("Connected. DAVE checks Fathom every 5 minutes.");
    expect(connectionSummary({ ...base, key: { ...base.key, saved: false } })).toBe("Not connected.");
    expect(connectionSummary({ ...base, key: { ...base.key, state: "invalid" } })).toBe("Fathom rejected the saved key.");
    expect(connectionSummary({ ...base, key: { ...base.key, storageError: true } })).toContain("Keychain is not available");
    expect(connectionSummary({ ...base, settings: { ...base.settings, fathomEmail: "" } })).toContain("Enter your Fathom email");
    expect(connectionSummary({ ...base, settings: { ...base.settings, paused: true } })).toContain("paused");
  });
});

describe("promise filters: when and who", async () => {
  const { companyChoices, filterItems, filterSummary, itemsByMeeting, matchesSearch, windowCounts, windowStart } = await import("../src/ui/meetings-model.ts");
  const at = (d: number, h = 10) => new Date(2026, 8, 30 - d, h, 0, 0).toISOString();
  const list = [
    item({ id: "a", recordingId: "1", meetingAt: at(0), companies: ["triten.com"], text: "Send the pricing deck", atSeconds: 50 }),
    item({ id: "b", recordingId: "1", meetingAt: at(0), companies: ["triten.com"], text: "Book the demo", atSeconds: 10 }),
    item({ id: "c", recordingId: "2", meetingAt: at(3), companies: ["Acme Corp"], text: "Share the roadmap" }),
    item({ id: "d", recordingId: "3", meetingAt: at(20), companies: ["triten.com"], text: "Fix invoices" }),
    item({ id: "e", recordingId: "4", meetingAt: at(90), companies: [], meetingTitle: "Triten kickoff", text: "Old promise" }),
  ];

  it("starts today at local midnight and the week six days before", () => {
    expect(windowStart("today", NOW)?.getTime()).toBe(new Date(2026, 8, 30).getTime());
    expect(windowStart("week", NOW)?.getTime()).toBe(new Date(2026, 8, 24).getTime());
    expect(windowStart("all", NOW)).toBeNull();
  });

  it("filters by meeting date and by company, title or wording", () => {
    const ids = (w: "today" | "week" | "month" | "all", s = "") => filterItems(list, { window: w, search: s }, NOW).map(i => i.id);
    expect(ids("today")).toEqual(["a", "b"]);
    expect(ids("week")).toEqual(["a", "b", "c"]);
    expect(ids("month", "triten")).toEqual(["a", "b", "d"]);
    expect(ids("all", "Triten")).toEqual(["a", "b", "d", "e"]);
    expect(ids("all", "triten pricing")).toEqual(["a"]);
    expect(matchesSearch(list[2]!, "acme")).toBe(true);
  });

  it("counts each window for the current search", () => {
    expect(windowCounts(list, "triten", NOW)).toEqual({ today: 2, week: 2, month: 3, all: 4 });
  });

  it("groups by meeting, newest first, in the order things were said", () => {
    const groups = itemsByMeeting(filterItems(list, { window: "week", search: "" }, NOW));
    expect(groups.map(g => g.recordingId)).toEqual(["1", "2"]);
    expect(groups[0]!.items.map(i => i.id)).toEqual(["b", "a"]);
  });

  it("offers the busiest companies as chips and says what the list covers", () => {
    expect(companyChoices(list)).toEqual([{ name: "Acme", count: 5 }, { name: "triten.com", count: 3 }, { name: "Acme Corp", count: 1 }]);
    expect(companyChoices([item({ projectName: null, companies: [] })])).toEqual([]);
    expect(filterSummary(2, 1, ["promise", "promises"], "today", " triten ")).toBe("2 promises from 1 meeting today matching “triten”");
    expect(filterSummary(0, 0, ["promise", "promises"], "week", "")).toBe("0 promises in the last 7 days");
  });
});
