import { describe, expect, it } from "vitest";
import type { AskStreamEvent } from "../src/ask/types.ts";
import { createNdjsonParser, formatScopeSummary, groupSources, isFathomUrl, parseInline, splitMarkdownBlocks, tokenizeCitations } from "../src/ui/ask-model.ts";
import { legacyRedirect, libraryLink, parseRoute, safeReturn } from "../src/ui/navigation.ts";

const id = `at-${"a1".repeat(12)}`;

describe("ask navigation", () => {
  it("opens ask with a validated thread", () => {
    expect(parseRoute("#library?section=ask")).toMatchObject({ destination: "library", section: "ask", thread: null, invalidSelection: false });
    expect(parseRoute(libraryLink("ask", { thread: id }))).toMatchObject({ destination: "library", section: "ask", thread: id });
    expect(parseRoute("#library?section=ask&thread=at-XYZ")).toMatchObject({ thread: null, invalidSelection: true });
    expect(parseRoute(`#library?section=meetings&thread=${id}`).thread).toBeNull();
    expect(legacyRedirect(`#ask?thread=${id}`)).toBe(`#library?section=ask&thread=${id}`);
    expect(safeReturn(`#library?section=ask&thread=${id}&secret=1`)).toBe(`#library?section=ask&thread=${id}`);
    expect(safeReturn("#library?section=ask&thread=bad")).toBeNull();
  });
});

describe("citations", () => {
  it("tokenizes single and grouped refs", () => {
    expect(tokenizeCitations("a [E1] b [E1, E2] c [E12]")).toEqual([
      { type: "text", text: "a " }, { type: "cite", refs: ["E1"], raw: "[E1]" }, { type: "text", text: " b " },
      { type: "cite", refs: ["E1", "E2"], raw: "[E1, E2]" }, { type: "text", text: " c " }, { type: "cite", refs: ["E12"], raw: "[E12]" },
    ]);
  });
  it("ignores malformed refs", () => {
    for (const s of ["[Ex]", "[E0]", "[E]", "[e1]", "[E1,]", "[E01]"]) expect(tokenizeCitations(s)).toEqual([{ type: "text", text: s }]);
  });
  it("parses inline markdown around citations", () => {
    expect(parseInline("**Yes** and `x` *so* [E3]").map(t => t.type)).toEqual(["bold", "text", "code", "text", "italic", "text", "cite"]);
  });
});

describe("markdown blocks", () => {
  it("splits headings, paragraphs, lists and code", () => {
    expect(splitMarkdownBlocks("## Title\nOne\ntwo\n\n- a\n- b\n1. x\n2. y\n\n```\ncode\n```\nend")).toEqual([
      { type: "heading", level: 2, text: "Title" }, { type: "paragraph", text: "One\ntwo" },
      { type: "list", ordered: false, items: ["a", "b"] }, { type: "list", ordered: true, items: ["x", "y"] },
      { type: "code", text: "code" }, { type: "paragraph", text: "end" },
    ]);
  });
  it("keeps earlier blocks stable while streaming", () => {
    const full = "Intro para.\n\n- one\n- two";
    expect(splitMarkdownBlocks(full.slice(0, 15))[0]).toEqual(splitMarkdownBlocks(full)[0]);
  });
});

describe("ndjson", () => {
  it("handles chunk boundaries mid-line and bad lines", () => {
    const events: AskStreamEvent[] = []; const bad: string[] = [];
    const p = createNdjsonParser(e => events.push(e), l => bad.push(l));
    p.push('{"type":"delta","te'); p.push('xt":"Hel"}\n{"type":"del'); p.push('ta","text":"lo"}\nnot json\n\n');
    p.push('{"type":"delta","text":"!"}');
    expect(events.length).toBe(2);
    p.flush();
    expect(events.map(e => e.type === "delta" ? e.text : "")).toEqual(["Hel", "lo", "!"]);
    expect(bad).toEqual(["not json"]);
  });
});

describe("formatting", () => {
  it("formats the scope summary", () => {
    expect(formatScopeSummary({ total: 42, from: "2025-03-04T10:00:00Z", to: "2026-11-01", waiting: 3 })).toBe("42 meetings · Mar 2025 – Nov 2026 · 3 waiting for transcripts");
    expect(formatScopeSummary({ total: 1, from: "2026-11-01", to: "2026-11-02", waiting: 0 })).toBe("1 meeting · Nov 2026");
    expect(formatScopeSummary({ total: 0, from: null, to: null, waiting: 0 })).toBe("0 meetings");
  });
  it("allows only fathom links", () => {
    expect(isFathomUrl("https://fathom.video/calls/1?timestamp=3")).toBe(true);
    expect(isFathomUrl("https://app.fathom.ai/x")).toBe(true);
    for (const u of ["http://fathom.video/x", "https://evilfathom.video/", "javascript:alert(1)", null]) expect(isFathomUrl(u)).toBe(false);
  });
  it("groups sources chronologically", () => {
    const s = (ref: string, rec: string, at: string, sec: number) => ({ ref, recordingId: rec, meetingTitle: rec, meetingAt: at, atSeconds: sec, time: "", speaker: null, excerpt: "", kind: "transcript" as const, url: null });
    const g = groupSources([s("E1", "b", "2026-02-01", 50), s("E2", "a", "2026-01-01", 9), s("E3", "b", "2026-02-01", 5)]);
    expect(g.map(x => [x.recordingId, x.sources.map(y => y.ref)])).toEqual([["a", ["E2"]], ["b", ["E3", "E1"]]]);
  });
});

describe("ask atmosphere helpers", async () => {
  const { personInitials, avatarHue, AVATAR_HUES, libraryProgress, searchingLine } = await import("../src/ui/ask-model.ts");
  const { attendeeFaces, companyDomains, meetingDays } = await import("../src/ui/meetings-model.ts");
  it("makes initials", () => {
    expect(personInitials("Jan de Vries")).toBe("JV");
    expect(personInitials("ana@acme.com")).toBe("AN");
    expect(personInitials("  ")).toBe("?");
    expect(personInitials("Émile")).toBe("ÉM");
  });
  it("hashes a stable colour slot", () => {
    expect(avatarHue("Ana@Acme.com")).toBe(avatarHue("ana@acme.com"));
    for (const k of ["a", "b", "jan", "x@y.z", ""]) { const h = avatarHue(k); expect(h).toBeGreaterThanOrEqual(0); expect(h).toBeLessThan(AVATAR_HUES); }
    expect(new Set(["ana", "bob", "cy", "dee", "eve", "fay", "gus", "hal"].map(avatarHue)).size).toBeGreaterThan(2);
  });
  it("shows real backfill progress", () => {
    const base = { connected: true, openAIConnected: true, meetings: 300, searchable: 120, waiting: 0, backfill: { done: false, lastRunAt: null, error: null, oldest: null } };
    expect(libraryProgress(base)).toEqual({ label: "Backfilling history… 120 of 300 searchable", value: 40, tone: "blue" });
    expect(libraryProgress({ ...base, backfill: { ...base.backfill, done: true }, waiting: 2 })).toMatchObject({ value: null, tone: "green", label: "300 meetings · 120 searchable · 2 waiting" });
    expect(libraryProgress({ ...base, backfill: { ...base.backfill, error: "x" } }).tone).toBe("amber");
    expect(libraryProgress({ ...base, meetings: 0, searchable: 0 }).value).toBe(0);
  });
  it("says what DAVE is searching", () => {
    expect(searchingLine(null)).toBe("Finding relevant excerpts…");
    expect(searchingLine({ inScope: 50, searchable: 42, used: 0, cited: 0, from: null, to: null, notes: [] } as never)).toBe("Searching 42 meetings…");
    expect(searchingLine({ inScope: 1, searchable: 1, used: 1, cited: 0, from: null, to: null, notes: [] } as never)).toBe("Searching 1 meeting · reading 1…");
  });
  it("builds avatar stacks, company badges and day groups", () => {
    const people = [{ name: "Ana", email: "ana@a.com" }, { name: null, email: "ANA@a.com" }, { name: null, email: "bo@b.com" }, { name: null, email: null }, { name: "Cy", email: null }];
    expect(attendeeFaces(people, 2)).toEqual({ faces: [{ key: "ana@a.com", name: "Ana" }, { key: "bo@b.com", name: "bo@b.com" }], more: 1 });
    expect(companyDomains([{ external: true, domain: "Zed.io" }, { external: false, domain: "me.com" }, { external: true, domain: "acme.com" }, { external: true, domain: "zed.io" }])).toEqual(["acme.com", "zed.io"]);
    const days = meetingDays([{ startedAt: "2026-11-10T09:00:00", createdAt: "" }, { startedAt: null, createdAt: "2026-11-11T09:00:00" }, { startedAt: "2026-11-10T15:00:00", createdAt: "" }]);
    expect(days.map(d => [d.day, d.meetings.length])).toEqual([["2026-11-11", 1], ["2026-11-10", 2]]);
  });
});

describe("export intent", () => {
  it("tells 'turn this into a PDF' (convert the last answer) from 'write a memo as a Word doc' (ask, then save)", async () => {
    const { exportIntent } = await import("../src/ui/ask-model.ts");
    expect(exportIntent("turn this into a pdf")).toEqual({ format: "pdf", convertOnly: true });
    expect(exportIntent("Can you export that as a Word document?")).toEqual({ format: "docx", convertOnly: true });
    expect(exportIntent("save it as markdown")).toEqual({ format: "md", convertOnly: true });
    expect(exportIntent("pdf please")).toEqual({ format: "pdf", convertOnly: false });
    expect(exportIntent("Write a partner update on the Yardi rollout as a Word doc")).toEqual({ format: "docx", convertOnly: false });
    expect(exportIntent("Make a PDF summary of everything Brent promised since August")).toEqual({ format: "pdf", convertOnly: false });
    expect(exportIntent("What did the PDF from Elijah say about pricing?")).toBeNull();
    expect(exportIntent("Which word did Brent use for the budget?")).toBeNull();
    expect(exportIntent("What did we decide?")).toBeNull();
  });
});

describe("citation ranges", () => {
  it("expands [E3–E5] and mixed groups into chips; the server keeps valid ones", async () => {
    const { tokenizeCitations } = await import("../src/ui/ask-model.ts");
    const { validateCitations } = await import("../src/ask/prompt.ts");
    expect(tokenizeCitations("x [E64–E66] y [E20-E21, E66]")).toEqual([
      { type: "text", text: "x " }, { type: "cite", refs: ["E64", "E65", "E66"], raw: "[E64–E66]" },
      { type: "text", text: " y " }, { type: "cite", refs: ["E20", "E21", "E66"], raw: "[E20-E21, E66]" }]);
    const out = validateCitations("A [E1–E3].", [{ ref: "E1" }, { ref: "E2" }] as never);
    expect(out.content).toBe("A [E1, E2].");
    expect(out.invalid).toEqual(["E3"]);
  });
});

describe("ask markdown tables", async () => {
  const { splitMarkdownBlocks } = await import("../src/ui/ask-model.ts");
  it("reads a GitHub table with citations and leaves lone pipes as text", () => {
    expect(splitMarkdownBlocks("Intro\n\n| A | B |\n|---|:--:|\n| x [E1] | y |\n| z | w |\n\nAfter")).toEqual([
      { type: "paragraph", text: "Intro" },
      { type: "table", header: ["A", "B"], rows: [["x [E1]", "y"], ["z", "w"]] },
      { type: "paragraph", text: "After" },
    ]);
    expect(splitMarkdownBlocks("| not a table |")).toEqual([{ type: "paragraph", text: "| not a table |" }]);
  });
});
