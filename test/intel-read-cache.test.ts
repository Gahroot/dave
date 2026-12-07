import { afterEach, describe, expect, it } from "vitest";
import { createProposalService, sanitize } from "../src/intel/proposals.ts";
import { intelService } from "../src/intel/service.ts";
import { redactSecrets } from "../src/voice/safety.ts";
import type { Portfolio } from "../src/shared/types.ts";
import { intelHarness } from "./intel-fixture.ts";

let h: ReturnType<typeof intelHarness> | undefined;
afterEach(() => { h?.close(); h = undefined; });

/** sanitize() as it was before the quote matcher: one RegExp per quote and per 8-word run, applied in order. */
function sanitizeBefore(text: string, max: number, quotes: readonly string[] = [], keepLines = false): string {
  const URL = /\b(?:https?|ftp|file|wss?):\/\/[^\s<>"')]+/gi;
  const WWW = /\bwww\.[a-z0-9-]+(?:\.[a-z0-9-]+)+[^\s<>"')]*/gi;
  const EMAIL = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
  let out = redactSecrets(text).replace(URL, "[link removed]").replace(WWW, "[link removed]").replace(EMAIL, "[email removed]");
  for (const q of quotes) {
    const n = q.trim();
    if (n.length < 12) continue;
    out = out.split(new RegExp(n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi")).join("[quote removed]");
    const words = n.split(/\s+/);
    for (let i = 0; i + 8 <= words.length; i++) {
      const run = words.slice(i, i + 8).join(" ");
      out = out.split(new RegExp(run.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi")).join("[quote removed]");
    }
  }
  out = keepLines ? out.split("\n").map((l) => l.replace(/[ \t]+/g, " ").trimEnd()).join("\n").trim() : out.replace(/\s+/g, " ").trim();
  return out.length <= max ? out : `${out.slice(0, Math.max(0, max - 1)).trimEnd()}…`;
}

describe("sanitize quote removal matches the per-pattern RegExp version byte for byte", () => {
  const quotes = [
    "Honestly we need the invoice export working before the board meets in November",
    "WE NEED THE INVOICE EXPORT working before Christmas, it’s really urgent for us",
    "short one",
    "  Straße σοφία ς Kelvin K and ſ long s, with (parens) [brackets] and $dollars^ inside it  ",
    "[quote removed] [quote removed] [quote removed] [quote removed] [quote removed]",
    "the board meets in November and then we need the invoice export working before",
    "a b c d e f g h i j k l m n o p",
  ];
  const texts = [
    "She said: honestly WE NEED the invoice export working before the board meets in november!",
    "we need the invoice export working before christmas, it’s really urgent for us — and before the board meets in November",
    "straße ΣΟΦΊΑ Σ kelvin k and S long S, with (parens) [brackets] and $dollars^ inside it",
    "straße σοφία σ Kelvin K and ſ long s, with (parens) [brackets] and $dollars^ inside it",
    "A B C D E F G H I J K L M N O P Q",
    "[quote removed] [QUOTE REMOVED] [quote removed] [quote removed] [quote removed] [quote removed]",
    "the board meets in November and then we need the invoice export working before the board meets in November",
    "nothing to see here at https://x.example/a, mail bob@corp.example",
    "line one\n  line   two the board meets in November and then we need the\n\nline three",
    "",
    "tiny",
  ];
  it("on hand-picked cases, including Unicode case folding and replacements that create new matches", () => {
    for (const t of texts) for (const keep of [false, true]) for (const max of [40, 6000]) {
      expect(sanitize(t, max, quotes, keep)).toBe(sanitizeBefore(t, max, quotes, keep));
      expect(sanitize(t, max, [], keep)).toBe(sanitizeBefore(t, max, [], keep));
    }
  });
  it("on random mixes of quote fragments", () => {
    let seed = 7;
    const rnd = (n: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
    const words = [...quotes.join(" ").split(/\s+/).filter(Boolean), "[quote", "removed]", "INVOICE", "Export", "σ", "ς", "K", "\n"];
    for (let k = 0; k < 400; k++) {
      const t = Array.from({ length: 5 + rnd(60) }, () => words[rnd(words.length)]).join(rnd(3) ? " " : "  ");
      expect(sanitize(t, 6000, quotes, k % 2 === 0)).toBe(sanitizeBefore(t, 6000, quotes, k % 2 === 0));
    }
  });
});

describe("intel reads reuse work without changing output", () => {
  async function seeded() {
    h = intelHarness([{ id: "p1", name: "Acme" }, { id: "p2", name: "Billing" }]);
    h.addItem({ id: "mi-000000000000000000000001", recordingId: "1", kind: "commitment", text: "Build the invoice export in Acme using the Billing API", quote: "Honestly we need the invoice export working before the board meets in November", due: "2026-10-20" });
    h.addItem({ id: "mi-000000000000000000000002", recordingId: "1", kind: "suggestion", role: "client", text: "Maybe add a dark mode someday", quote: "it would be cool to have a dark mode at some point", strength: "tentative" });
    h.addItem({ id: "mi-000000000000000000000003", recordingId: "2", project: "p2", kind: "commitment", text: "Schedule the training walkthrough with the client team", quote: "Let us book a walkthrough with my whole team next week", due: "2026-10-18" });
    await h.intel.reconcile();
    return createProposalService({ db: h.db, intel: h.intel, now: () => new Date("2026-10-12T09:00:00.000Z") });
  }

  it("a single proposal is exactly the one in the list, for every id", async () => {
    const svc = await seeded();
    const list = svc.list().proposals;
    expect(list.length).toBeGreaterThanOrEqual(3);
    expect(list.some((p) => p.nonExecutableReason === "tentative")).toBe(true);
    for (const p of list) expect(JSON.stringify(svc.get(p.proposalId))).toBe(JSON.stringify(p));
    expect(svc.get("0000000000000000")).toBeNull();
    // A hidden project's proposals disappear from both.
    h!.state.projects = h!.state.projects.map((p) => (p.id === "p1" ? { ...p, override: { ...p.override, hidden: true } } : p));
    const visible = svc.list().proposals;
    for (const p of list) expect(svc.get(p.proposalId)).toEqual(visible.find((x) => x.proposalId === p.proposalId) ?? null);
  });

  it("with a snapshot revision, focus, objectives and proposals are identical and the snapshot is read once per revision", async () => {
    const svc = await seeded();
    const base = h!.state;
    let reads = 0, rev = "r1";
    const portfolio = (): Portfolio => ({ generatedAt: "2026-10-12T09:00:00.000Z", active: base.projects, other: [], hidden: [], today: [], inbox: [], issues: [] });
    const cached = intelService(h!.db, { latest: () => { reads++; return portfolio(); }, latestRevision: () => rev, now: () => new Date("2026-10-12T09:00:00.000Z") });
    const cachedSvc = createProposalService({ db: h!.db, intel: cached, now: () => new Date("2026-10-12T09:00:00.000Z") });
    expect(JSON.stringify(cached.focus())).toBe(JSON.stringify(h!.intel.focus()));
    expect(JSON.stringify(cached.objectives())).toBe(JSON.stringify(h!.intel.objectives()));
    expect(JSON.stringify(cachedSvc.list())).toBe(JSON.stringify(svc.list()));
    expect(reads).toBe(1);
    // A new scan (new revision) is picked up on the next read.
    base.projects = base.projects.map((p) => (p.id === "p2" ? { ...p, name: "Billing Two" } : p));
    expect(cached.portfolioProjects().find((p) => p.id === "p2")?.name).toBe("Billing");
    rev = "r2";
    expect(cached.portfolioProjects().find((p) => p.id === "p2")?.name).toBe("Billing Two");
    expect(reads).toBe(2);
    expect(JSON.stringify(cachedSvc.list())).toBe(JSON.stringify(svc.list()));
  });
});
