import { afterEach, describe, expect, it } from "vitest";
import { channelHarness, type ChannelHarness } from "./channels-fixture.ts";
import { channelDetail, createChannel, home, markViewed, patchChannel, pausePreview, reorder } from "../src/channels/portfolio.ts";
import { addSources, catalog, impact, moveSource, removeSource } from "../src/channels/sources.ts";
import { review } from "../src/channels/review.ts";
import { assign, talk, talkInChannel, undoLastEntry } from "../src/channels/talk.ts";
import { understanding } from "../src/channels/understanding.ts";
import { ask } from "../src/channels/ask.ts";
import { briefing } from "../src/channels/briefing.ts";
import { searchHistory } from "../src/channels/history.ts";
import { importLegacy, legacyPreview } from "../src/channels/legacy.ts";
import { addReminder, patchFact, undo } from "../src/channels/edits.ts";
import { listFacts, requireChannel } from "../src/channels/store.ts";

const hs: ChannelHarness[] = [];
afterEach(() => { for (const h of hs.splice(0)) h.close(); });
function setup(opts: { connected?: boolean } = {}) { const h = channelHarness(opts); hs.push(h); return h; }
const J = (o: unknown) => JSON.stringify(o);
const facts = (h: ChannelHarness, id: string, all = false) => listFacts(h.db, id, all);

describe("portfolio home", () => {
  it("first run, owner order, pin, pause, archive and restore; never ranked by activity", () => {
    const h = setup();
    h.addProject("p1", "northline-app");
    expect(home(h.services)).toMatchObject({ firstRun: true, cards: [] });
    const a = createChannel(h.services, { name: "Northline", client: "Northline Advisors" });
    const b = createChannel(h.services, { name: "Daybook", kind: "internal", group: "Products" });
    const c = createChannel(h.services, { name: "Pine Street" });
    expect(home(h.services).cards.map((x) => x.channel.name)).toEqual(["Northline", "Daybook", "Pine Street"]);
    reorder(h.services, [c, a]);
    expect(home(h.services).cards.map((x) => x.channel.id)).toEqual([c, a, b]);
    patchChannel(h.services, b, { pinned: true });
    expect(home(h.services).cards.map((x) => x.channel.id)).toEqual([b, c, a]);
    // A surge of activity in a channel never changes the order.
    for (let i = 0; i < 5; i++) addReminder(h.services, a, { kind: "remind", text: `r${i}`, factId: null, dueAt: null, untilText: null, unlessText: null });
    expect(home(h.services).cards.map((x) => x.channel.id)).toEqual([b, c, a]);
    patchChannel(h.services, c, { state: "archived" });
    const hm = home(h.services);
    expect(hm.cards.map((x) => x.channel.id)).toEqual([b, a]);
    expect(hm).toMatchObject({ archivedCount: 1, firstRun: false, groups: ["Products"] });
    patchChannel(h.services, c, { state: "active" });
    expect(home(h.services).archivedCount).toBe(0);
    // Discovery never creates channels.
    expect(home(h.services).cards).toHaveLength(3);
  });

  it("quiet and unchecked are distinct; pause preview lists dated obligations and reminders", async () => {
    const h = setup({ connected: false });
    const a = createChannel(h.services, { name: "Northline" });
    let card = home(h.services).cards[0]!;
    expect(card.check).toBe("no_sources");
    expect(card.checkDetail).toContain("No sources");
    h.addDoc("d0", "Unreadable.pdf", "", "failed");
    const only = createChannel(h.services, { name: "Daybook" });
    addSources(h.services, only, [{ kind: "document", ref: "d0" }]);
    expect(home(h.services).cards.find((c) => c.channel.id === only)!.check).toBe("unchecked");
    h.addDoc("d1", "Signed scope.pdf", "The export must reconcile totals.");
    addSources(h.services, a, [{ kind: "document", ref: "d1" }]);
    card = home(h.services).cards[0]!;
    expect(card.check).toBe("checked");
    expect(card.quiet).toBe(true);
    h.addDoc("d2", "Scan.pdf", "", "failed");
    addSources(h.services, a, [{ kind: "document", ref: "d2" }]);
    card = home(h.services).cards[0]!;
    expect(card.check).toBe("partial");
    expect(card.checkDetail).toContain("Scan.pdf");
    addReminder(h.services, a, { kind: "remind", text: "Chase the sample", factId: null, dueAt: "2026-12-23T00:00:00.000Z", untilText: null, unlessText: null });
    h.state.connected = true;
    h.reply(J({ intent: "update", reply: "Planning around Thursday.", ops: [{ op: "add_fact", kind: "date", subject: "review call", text: "Client review call Thursday", party: "client", dueAt: "2026-12-24" }] }));
    await talkInChannel(h.services, a, { text: "The call moved to Thursday", medium: "text", documentId: null });
    const pv = pausePreview(h.services, a);
    expect(pv.obligations.map((l) => l.text)).toEqual(["Client review call Thursday"]);
    expect(pv.reminders.map((r) => r.text)).toEqual(["Chase the sample"]);
    expect(home(h.services).cards[0]!.nextDate).toEqual({ at: "2026-12-23T00:00:00.000Z", text: "Chase the sample" });
  });

  it("changedSinceViewed reflects material changes after the owner last looked", async () => {
    const h = setup({ connected: false });
    const a = createChannel(h.services, { name: "Northline" });
    expect(home(h.services).cards[0]!.changedSinceViewed).toBe(false);
    h.advance(60_000);
    await talkInChannel(h.services, a, { text: "Jen owns the sample", medium: "text", documentId: null });
    expect(home(h.services).cards[0]!.changedSinceViewed).toBe(true);
    h.advance(60_000);
    markViewed(h.services, a);
    expect(home(h.services).cards[0]!.changedSinceViewed).toBe(false);
  });
});

describe("catalog and sources", () => {
  it("lists discovered material with the channels using it; coverage, soft removal, explicit re-add, impact and move", async () => {
    const h = setup();
    h.addProject("p2", "zeta-importer"); h.addProject("p1", "alpha-app"); h.addProject("p3", "gone", false);
    h.addDoc("d1", "Signed scope.pdf", "Scope text");
    h.addMeeting("r1", "Northline weekly 3 Dec"); h.addMeeting("r2", "Northline weekly 10 Dec", "imported");
    const a = createChannel(h.services, { name: "Northline" });
    const b = createChannel(h.services, { name: "Fieldstone" });
    addSources(h.services, a, [{ kind: "project", ref: "p1" }, { kind: "project", ref: "p2", role: "comparison", roleNote: "old importer" }, { kind: "project", ref: "p3" }, { kind: "meeting", ref: "r2" }, { kind: "document", ref: "d1" }]);
    const cat = catalog(h.services, "");
    expect(cat.projects.map((p) => p.name)).toEqual(["alpha-app", "gone", "zeta-importer"]);
    expect(cat.projects[0]!.channelIds).toEqual([a]);
    expect(cat.series).toEqual([{ key: expect.stringContaining("series:"), label: "Northline weekly 3 Dec", count: 2 }]);
    expect(catalog(h.services, "zeta").projects.map((p) => p.id)).toEqual(["p2"]);
    const d = channelDetail(h.services, a);
    const byRef = Object.fromEntries(d.sources.map((s) => [s.ref, s]));
    expect(byRef.p1!.state).toBe("readable");
    expect(byRef.p3!.state).toBe("unavailable");
    expect(byRef.r2!.state).toBe("partial");
    expect(byRef.p2).toMatchObject({ role: "comparison", roleNote: "old importer" });
    expect(d.coverage).toMatchObject({ selected: 5, unavailable: 1, partial: 1 });

    // A reviewed fact from the document depends on it.
    const objective = J({ facts: [{ kind: "objective", subject: "monthly review", text: "Analysts finish the monthly review without rebuilding the workbook", party: "client", locator: "§1" }] });
    for (let i = 0; i < 4; i++) h.reply((req) => req.user.includes("Source: Signed scope.pdf") ? objective : J({ facts: [] }));
    await review(h.services, a);
    const src = d.sources.find((s) => s.ref === "d1")!;
    expect(impact(h.services, a, src.id).map((l) => l.text)).toEqual(["Analysts finish the monthly review without rebuilding the workbook"]);
    removeSource(h.services, a, src.id);
    const after = channelDetail(h.services, a);
    expect(after.sources.find((s) => s.id === src.id)!.removedAt).not.toBeNull();
    expect(after.understanding.objective).toBeNull();
    expect(catalog(h.services, "Signed").documents[0]!.channelIds).toEqual([]);
    // Re-adding is explicit and re-activates the same row.
    addSources(h.services, a, [{ kind: "document", ref: "d1" }]);
    expect(channelDetail(h.services, a).sources.filter((s) => s.ref === "d1")).toHaveLength(1);
    expect(channelDetail(h.services, a).understanding.objective?.text).toContain("monthly review");
    // Move: association only, never facts.
    moveSource(h.services, a, src.id, b);
    expect(channelDetail(h.services, b).sources.map((s) => s.ref)).toEqual(["d1"]);
    expect(facts(h, b)).toEqual([]);
    expect(channelDetail(h.services, a).sources.find((s) => s.ref === "d1")!.removedAt).not.toBeNull();
  });
});

describe("review", () => {
  it("is idempotent, never overwrites locked facts or resurrects dismissed ones, and keeps comparison material out of direction", async () => {
    const h = setup();
    h.addDoc("d1", "Signed scope.pdf", "Phase 1: export reconciles totals. Dashboard redesign proposed.");
    h.addProject("p9", "old-importer");
    const a = createChannel(h.services, { name: "Northline" });
    addSources(h.services, a, [{ kind: "document", ref: "d1" }, { kind: "project", ref: "p9", role: "comparison" }]);
    const docReply = J({ facts: [
      { kind: "commitment", subject: "export totals", text: "Export reconciles totals", party: "me", locator: "§2.2" },
      { kind: "idea", subject: "dashboard redesign", text: "Dashboard redesign", party: null },
      { kind: "date", subject: "review date", text: "Review on 20 Dec", dueAt: "2026-12-20" },
    ] });
    const cmpReply = J({ facts: [{ kind: "direction", subject: "importer direction", text: "Rebuild the importer" }] });
    const route = (doc: string) => (req: { user: string }) => req.user.includes("Source: Signed scope.pdf") ? doc : cmpReply;
    h.reply(route(docReply), route(docReply));
    await review(h.services, a);
    let fs = facts(h, a);
    expect(fs.map((f) => f.kind).sort()).toEqual(["commitment", "context", "date", "idea"]);
    expect(fs.find((f) => f.kind === "context")!.text).toContain("Rebuild the importer");
    expect(fs.find((f) => f.kind === "commitment")!.refs[0]).toMatchObject({ kind: "document", ref: "d1", locator: "§2.2" });
    // Owner corrects one, dismisses another.
    const commit = fs.find((f) => f.kind === "commitment")!;
    const idea = fs.find((f) => f.kind === "idea")!;
    patchFact(h.services, a, commit.id, { text: "Export reconciles totals against the March sample" });
    patchFact(h.services, a, idea.id, { status: "dismissed", statusReason: "dropped, not shipped" });
    const docReply2 = J({ facts: [
      { kind: "commitment", subject: "export totals", text: "Export reconciles totals (v2)" },
      { kind: "idea", subject: "dashboard redesign", text: "Dashboard redesign" },
      { kind: "date", subject: "review date", text: "Review on 20 Dec", dueAt: "2026-12-20" },
    ] });
    h.reply(route(docReply2), route(docReply2));
    await review(h.services, a);
    fs = facts(h, a, true);
    expect(fs.filter((f) => f.status === "current").map((f) => f.kind).sort()).toEqual(["commitment", "context", "date"]);
    expect(fs.find((f) => f.id === commit.id)!.text).toBe("Export reconciles totals against the March sample");
    expect(fs.find((f) => f.id === idea.id)!.status).toBe("dismissed");
    expect(fs.filter((f) => f.subjectKey === idea.subjectKey)).toHaveLength(1);
  });

  it("without the model marks coverage and stays provisional", async () => {
    const h = setup({ connected: false });
    h.addDoc("d1", "Scope.pdf", "text");
    const a = createChannel(h.services, { name: "Northline" });
    addSources(h.services, a, [{ kind: "document", ref: "d1" }]);
    const r = await review(h.services, a);
    expect(r.summary).toMatch(/connect|model|ChatGPT/i);
    const d = channelDetail(h.services, a);
    expect(d.sources[0]!.state).toBe("readable");
    expect(d.understanding.provisional).toBe(true);
    expect(facts(h, a)).toEqual([]);
  });
});

describe("talk", () => {
  it("without a channel: one named channel applies there; otherwise it waits with candidates, then assign; reassign undoes the first", async () => {
    const h = setup({ connected: false });
    const a = createChannel(h.services, { name: "Northline", client: "Northline Advisors" });
    const b = createChannel(h.services, { name: "Fieldstone" });
    const named = await talk(h.services, { text: "Northline: Jen sends the sample Wednesday", medium: "text", documentId: null, channelId: null });
    expect(named.needsChannel).toBe(false);
    if (named.needsChannel) throw new Error("expected applied");
    expect(named.effect.reply).toContain("For Northline");
    expect(named.effect.interpreted).toBe(false);
    expect(facts(h, a)).toHaveLength(1);
    expect(facts(h, a)[0]).toMatchObject({ kind: "note", private: true, basis: "owner" });

    const vague = await talk(h.services, { text: "let's talk about the export", medium: "text", documentId: null, channelId: null });
    expect(vague.needsChannel).toBe(true);
    if (!vague.needsChannel) throw new Error("expected needsChannel");
    expect(vague.candidates.map((c) => c.name)).toEqual(["Northline", "Fieldstone"]);
    expect(facts(h, a)).toHaveLength(1);
    expect(facts(h, b)).toHaveLength(0);
    const both = await talk(h.services, { text: "Northline and Fieldstone both late", medium: "text", documentId: null, channelId: null });
    expect(both.needsChannel).toBe(true);

    const r1 = await assign(h.services, vague.entry.id, a);
    expect(r1.entry.state).toBe("saved");
    expect(facts(h, a)).toHaveLength(2);
    // "That was the other client. Undo that."
    const r2 = await assign(h.services, vague.entry.id, b);
    expect(r2.effect.reply).toContain("Removed it from Northline");
    expect(facts(h, a).map((f) => f.text)).not.toContain("let's talk about the export");
    expect(facts(h, b).map((f) => f.text)).toEqual(["let's talk about the export"]);
  });

  it("brain dump: ops apply as one undoable change; ideas stay ideas; quiet keeps the exception; responsibility corrected", async () => {
    const h = setup();
    const a = createChannel(h.services, { name: "Northline" });
    h.reply((req) => {
      expect(req.operationId).toBe("channel-talk");
      return J({ intent: "update", reply: "I'll plan around Thursday's review. The dashboard is an idea and Phase 2 stays on hold.", unchanged: ["The contractual deadline"], question: null, ops: [
        { op: "add_fact", kind: "date", subject: "review call", text: "Client review call Thursday", party: "client", dueAt: "2026-12-24" },
        { op: "add_fact", kind: "dependency", subject: "sample", text: "Jen sends another sample Wednesday", party: "client", dueAt: "2026-12-23" },
        { op: "add_fact", kind: "idea", subject: "redo dashboard", text: "Redo the dashboard" },
        { op: "add_phase", name: "Phase 2", stage: "scoping", status: "on_hold" },
        { op: "bogus_op", text: "ignored" },
      ] });
    });
    const r = await talkInChannel(h.services, a, { text: "Okay, Northline. ...", medium: "voice", documentId: null });
    expect(r.effect).toMatchObject({ interpreted: true, unchanged: ["The contractual deadline"] });
    expect(r.effect.changeIds).toHaveLength(1);
    const fs = facts(h, a);
    expect(fs.find((f) => f.kind === "idea")).toMatchObject({ private: true, basis: "owner" });
    expect(fs.find((f) => f.kind === "dependency")).toMatchObject({ party: "client", private: false });
    let u = understanding(h.services, requireChannel(h.db, a), { persist: false });
    expect(u.waitingOn.map((l) => l.text)).toContain("Jen sends another sample Wednesday");
    expect(u.canWait.map((l) => l.text)).toContain("Redo the dashboard");

    // "That's my job. They're only supplying the sample." + quiet rule.
    const dep = fs.find((f) => f.kind === "dependency")!;
    const date = fs.find((f) => f.kind === "date")!;
    h.reply(J({ intent: "update", reply: "Testing is yours; they supply the sample.", ops: [
      { op: "add_fact", kind: "responsibility", subject: "testing owner", text: "Testing the export is my job", party: "me" },
      { op: "add_reminder", kind: "quiet", text: "Don't raise the sample", factId: dep.id, until: "the sample comes in", unless: "Thursday is at risk" },
      { op: "set_party", factIds: [date.id], party: "me" },
    ] }));
    await talkInChannel(h.services, a, { text: "That's my job...", medium: "text", documentId: null });
    u = understanding(h.services, requireChannel(h.db, a), { persist: false });
    expect(u.waitingOn.map((l) => l.text)).not.toContain("Jen sends another sample Wednesday");
    expect(u.canWait.find((l) => l.text === "Jen sends another sample Wednesday")?.consequence).toContain("Thursday is at risk");
    expect(facts(h, a).find((f) => f.id === date.id)!.party).toBe("me");

    // Undo the whole brain dump exactly.
    const firstChange = r.effect.changeIds[0]!;
    undo(h.services, a, firstChange);
    expect(facts(h, a).map((f) => f.kind)).toEqual(["responsibility"]);
    expect(channelDetail(h.services, a).phases.map((p) => p.status)).toEqual(["closed"]);
  });

  it("questions and hypotheticals never write; crossed-off keeps why; 'I told them yes' records the owner's account and asks what yes covers", async () => {
    const h = setup();
    const a = createChannel(h.services, { name: "Northline" });
    h.reply(J({ intent: "hypothetical", reply: "Rebuilding would reopen the export scope.", ops: [{ op: "add_fact", kind: "direction", subject: "rebuild", text: "Rebuild it" }] }));
    const hypo = await talkInChannel(h.services, a, { text: "Just thinking out loud. What if we rebuilt it?", medium: "text", documentId: null });
    expect(hypo.entry.state).toBe("asked");
    expect(hypo.effect.changeIds).toEqual([]);
    expect(facts(h, a)).toEqual([]);

    h.reply(J({ intent: "update", reply: "Noted.", ops: [{ op: "add_fact", kind: "commitment", subject: "csv export", text: "CSV export", party: "me" }] }));
    await talkInChannel(h.services, a, { text: "we owe them a CSV export", medium: "text", documentId: null });
    const csv = facts(h, a)[0]!;
    h.reply(J({ intent: "update", reply: "Set aside: you dropped it, it did not ship.", ops: [{ op: "set_fact_status", factId: csv.id, status: "dismissed", reason: "dropped, not shipped" }] }));
    await talkInChannel(h.services, a, { text: "I crossed that one off because we dropped it, not because it shipped", medium: "text", documentId: null });
    expect(facts(h, a, true)[0]).toMatchObject({ status: "dismissed", statusReason: "dropped, not shipped", locked: true });

    h.reply(J({ intent: "update", reply: "Recorded your account that you agreed by phone.", question: "Does that yes cover the totals fix, the new filter, or both?", ops: [{ op: "record_decision", kind: "scope_change_approved", by: "me (phone)", conditions: null }] }));
    const yes = await talkInChannel(h.services, a, { text: "I told them yes over the phone", medium: "voice", documentId: null });
    expect(yes.effect.question).toContain("cover");
    const d = h.db.prepare("SELECT basis, kind FROM channel_decisions WHERE channel_id = ?").all(a);
    expect(d).toEqual([{ basis: "owner_account", kind: "scope_change_approved" }]);
  });

  it("standing preferences flag a later conflicting commitment; ids from another channel are ignored", async () => {
    const h = setup();
    const a = createChannel(h.services, { name: "Northline" });
    const b = createChannel(h.services, { name: "Fieldstone" });
    h.reply(J({ intent: "update", reply: "Noted for Fieldstone.", ops: [{ op: "add_fact", kind: "note", subject: "private", text: "Fieldstone budget is tight" }] }));
    await talkInChannel(h.services, b, { text: "budget is tight", medium: "text", documentId: null });
    const other = facts(h, b)[0]!;
    h.reply(J({ intent: "update", reply: "I'll treat dashboard ideas as future phase.", ops: [{ op: "add_fact", kind: "preference", subject: "dashboard ideas", text: "Always treat dashboard ideas as future phase" }] }));
    await talkInChannel(h.services, a, { text: "Always treat dashboard ideas as future phase for this engagement.", medium: "text", documentId: null });
    h.reply(J({ intent: "update", reply: "Added.", ops: [
      { op: "add_fact", kind: "commitment", subject: "dashboard filters", text: "Deliver dashboard filters in Phase 1" },
      { op: "set_fact_status", factId: other.id, status: "retracted", reason: "x" },
    ] }));
    const r = await talkInChannel(h.services, a, { text: "We agreed to dashboard filters", medium: "text", documentId: null });
    expect(r.effect.conflicts[0]!.why).toContain("future phase");
    expect(facts(h, b)[0]!.status).toBe("current");
  });

  it("voice-style undo of the latest entry", async () => {
    const h = setup({ connected: false });
    const a = createChannel(h.services, { name: "Northline" });
    await talkInChannel(h.services, a, { text: "note one", medium: "voice", documentId: null });
    expect(undoLastEntry(h.services, a)!.state).toBe("undone");
    expect(facts(h, a)).toEqual([]);
    expect(undoLastEntry(h.services, a)).toBeNull();
  });
});

describe("understanding, ask and briefing", () => {
  it("is versioned by its basis, says when nothing needs the owner, and answers without the model", async () => {
    const h = setup({ connected: false });
    const a = createChannel(h.services, { name: "Northline" });
    const ch = () => requireChannel(h.db, a);
    const u1 = understanding(h.services, ch(), { persist: true });
    const u2 = understanding(h.services, ch(), { persist: true });
    expect(u2.version).toBe(u1.version);
    expect(u1.needsMe).toEqual([]);
    expect(u1.headline).toContain("No action needed from you right now.");
    expect(u1.provisional).toBe(true);
    await talkInChannel(h.services, a, { text: "Jen called", medium: "text", documentId: null });
    expect(understanding(h.services, ch(), { persist: true }).version).toBe(u1.version + 1);
    const r = await ask(h.services, a, "Catch me up in 20 seconds");
    expect(r).toMatchObject({ interpreted: false, short: understanding(h.services, ch(), { persist: false }).headline });
    const mine = await ask(h.services, a, "What did I tell you that isn't in the contract?");
    expect(mine.short).toContain("1 thing");
    const before = h.db.prepare("SELECT COUNT(*) AS n FROM channel_changes").get();
    await ask(h.services, a, "What would we lose if we dropped this?");
    expect(h.db.prepare("SELECT COUNT(*) AS n FROM channel_changes").get()).toEqual(before);
  });

  it("ask uses the model when available and keeps only this channel's refs", async () => {
    const h = setup();
    const a = createChannel(h.services, { name: "Northline" });
    h.reply(J({ intent: "update", reply: "ok", ops: [{ op: "add_fact", kind: "objective", subject: "objective", text: "Phase 1 sign-off", private: false }] }));
    await talkInChannel(h.services, a, { text: "We want Phase 1 sign-off", medium: "text", documentId: null });
    const f = facts(h, a)[0]!;
    h.reply(J({ short: "Not yet: one outcome is unverified.", detail: null, factIds: [f.id, "cf-ffffffffffffffffffffffff"], uncertainties: [] }));
    const r = await ask(h.services, a, "Can we call Phase 1 done?");
    expect(r).toMatchObject({ interpreted: true, short: "Not yet: one outcome is unverified." });
    expect(r.refs).toHaveLength(1);
  });

  it("briefing covers only the named selection, in portfolio order, explains why and never writes", async () => {
    const h = setup({ connected: false });
    const a = createChannel(h.services, { name: "Northline" });
    const b = createChannel(h.services, { name: "Daybook", kind: "internal" });
    const c = createChannel(h.services, { name: "Pine Street" });
    reorder(h.services, [c, b, a]);
    const before = h.db.prepare("SELECT id, position FROM channels ORDER BY id").all();
    const r = await briefing(h.services, { channelIds: [a, c, b], question: "Only show client work" });
    expect(r.entries.map((e) => e.name)).toEqual(["Pine Street", "Daybook", "Northline"]);
    expect(r.entries.map((e) => e.qualifies)).toEqual([true, false, true]);
    expect(r.entries[1]!.why).toContain("Left out");
    expect((await briefing(h.services, { channelIds: [a] })).entries).toHaveLength(1);
    expect(h.db.prepare("SELECT id, position FROM channels ORDER BY id").all()).toEqual(before);
  });
});

describe("history and legacy", () => {
  function legacyDb(h: ChannelHarness) {
    const at = "2026-10-01T00:00:00.000Z";
    h.db.prepare("INSERT INTO projects VALUES('p1','/w/north','north','2026-01-01','2026-01-01')").run();
    h.db.prepare("INSERT INTO direction_notes (id, project_id, text, source, created_at) VALUES ('n1','p1','Never start Phase 2 before sign-off','voice',?)").run(at);
    const ins = h.db.prepare(`INSERT INTO intel_items (id, project_id, kind, norm_key, title, detail, status, evidence_state, owner, due_date, lane, basis, provenance_json, last_supported_at, created_at, updated_at)
      VALUES (?1, 'p1', ?2, ?1, ?3, NULL, ?4, 'unknown', 'me', NULL, ?5, ?6, '[]', ?7, ?7, ?8)`);
    ins.run("i1", "requirement", "Export reconciles totals", "open", "finish_line", "confirmed", at, at);
    ins.run("i2", "commitment", "Inferred task from a commit", "open", "finish_line", "inferred", at, at);
    ins.run("i3", "commitment", "Old dashboard promise", "dropped", "finish_line", "confirmed", at, at);
  }

  it("history search is read-only and skips inferred items", () => {
    const h = setup();
    legacyDb(h);
    const hits = searchHistory(h.services, "phase 2");
    expect(hits.map((x) => x.text)).toContain("Never start Phase 2 before sign-off");
    expect(hits.map((x) => x.text)).not.toContain("Inferred task from a commit");
    expect(searchHistory(h.services, "x")).toEqual([]);
  });

  it("previews only confirmed records for selected projects; import is idempotent and one undoable change", () => {
    const h = setup();
    legacyDb(h);
    h.addProject("p1", "north");
    const a = createChannel(h.services, { name: "Northline" });
    expect(legacyPreview(h.services, a).candidates).toEqual([]);
    addSources(h.services, a, [{ kind: "project", ref: "p1" }]);
    const pv = legacyPreview(h.services, a);
    expect(pv.candidates.map((c) => c.text).sort()).toEqual(["Export reconciles totals", "Never start Phase 2 before sign-off", "Old dashboard promise"]);
    const keys = pv.candidates.map((c) => c.key);
    expect(importLegacy(h.services, a, keys)).toBe(3);
    expect(importLegacy(h.services, a, keys)).toBe(0);
    expect(legacyPreview(h.services, a).candidates).toEqual([]);
    expect(facts(h, a, true).find((f) => f.text === "Old dashboard promise")!.status).toBe("dismissed");
    expect(h.db.prepare("SELECT basis FROM channel_outcomes WHERE channel_id = ?").all(a)).toEqual([{ basis: "owner_account" }]);
    const change = channelDetail(h.services, a).changes.find((c) => c.kind === "legacy_import")!;
    undo(h.services, a, change.id);
    expect(facts(h, a)).toEqual([]);
    expect(legacyPreview(h.services, a).candidates).toHaveLength(3);
    expect(() => importLegacy(h.services, a, ["zz:nope"])).toThrow();
  });
});

describe("coverage and meetings", () => {
  it("names conclusions that rely on a source DAVE can no longer read; missing material is listed; meeting items are evidence, not tasks", async () => {
    const h = setup();
    h.addMeeting("77", "Northline review", "analyzed", [{ kind: "commitment", text: "Send another sample Wednesday", speakerRole: "client", strength: "firm", dueDate: "2026-12-23" } as never]);
    const a = createChannel(h.services, { name: "Northline" });
    addSources(h.services, a, [{ kind: "meeting", ref: "77" }, { kind: "document", ref: "missing:schedule-b", roleNote: "referenced in §4" }]);
    h.reply((req) => {
      expect(req.user).toContain("Observed (commitment, said by client, due 2026-12-23): Send another sample Wednesday");
      expect(req.system).toContain("never tasks");
      return J({ facts: [{ kind: "dependency", subject: "sample", text: "Client sends another sample Wednesday", party: "client", dueAt: "2026-12-23", locator: "12:31" }] });
    });
    await review(h.services, a);
    const f = facts(h, a)[0]!;
    expect(f).toMatchObject({ basis: "meeting", party: "client" });
    expect(f.refs[0]).toMatchObject({ kind: "meeting", ref: "77", locator: "12:31", link: "#library?rec=77" });
    // The meeting disappears from DAVE: the dependency is named as affected.
    h.services.meetings.list = () => [];
    const m = channelDetail(h.services, a).sources.find((s) => s.ref === "77")!;
    const { patchSource } = await import("../src/channels/sources.ts");
    patchSource(h.services, a, m.id, { retry: true });
    const d = channelDetail(h.services, a);
    expect(d.coverage).toMatchObject({ unavailable: 1, missing: 1 });
    expect(d.coverage.affected.find((x) => x.sourceId === m.id)!.conclusion).toBe("Client sends another sample Wednesday");
    expect(d.coverage.notes.join(" ")).toContain("schedule b is referenced but was not provided");
    expect(home(h.services).cards[0]!.check).toBe("unchecked");
  });
});

import { readTranscript } from "../src/channels/transcript.ts";
import { openDb as openTranscriptDb } from "../src/db/index.ts";
import fsT from "node:fs"; import osT from "node:os"; import pathT from "node:path";
it("reads a transcript only for imported/analyzed meetings, never forgotten or skipped ones", () => {
  const home = fsT.mkdtempSync(pathT.join(osT.tmpdir(), "dave-transcript-"));
  const db = openTranscriptDb(home);
  try {
    const cols = (db.prepare("PRAGMA table_info(meetings)").all() as { name: string; notnull: number; dflt_value: unknown }[]);
    const insert = (id: string, status: string) => {
      const vals: Record<string, unknown> = { recording_id: id, status, transcript_json: JSON.stringify([{ speaker: "Sam", email: null, timestamp: "00:12:31", text: "Reconcile to the cent." }]) };
      for (const c of cols) if (c.notnull && c.dflt_value === null && !(c.name in vals)) vals[c.name] = c.name.endsWith("_at") || c.name.includes("date") ? "2026-12-01T00:00:00Z" : c.name.endsWith("_json") ? "[]" : `x-${c.name}`;
      const keys = Object.keys(vals);
      db.prepare(`INSERT INTO meetings (${keys.join(",")}) VALUES (${keys.map(() => "?").join(",")})`).run(...keys.map((k) => vals[k] as string));
    };
    insert("1001", "analyzed"); insert("1002", "forgotten"); insert("1003", "skipped");
    expect(readTranscript(db, "1001")).toBe("[00:12:31] Sam: Reconcile to the cent.\n");
    expect(readTranscript(db, "1002")).toBeNull();
    expect(readTranscript(db, "1003")).toBeNull();
    expect(readTranscript(db, "9999")).toBeNull();
  } finally { db.close(); fsT.rmSync(home, { recursive: true, force: true }); }
});
