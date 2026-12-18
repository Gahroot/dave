import { afterEach, describe, expect, it } from "vitest";
import { channelHarness, type ChannelHarness } from "./channels-fixture.ts";
import { createToolExecutor, VOICE_TOOLS, type PreparedAction } from "../src/voice/tools.ts";
import { confirmStore } from "../src/voice/confirm.ts";
import { voiceStore } from "../src/voice/store.ts";
import { createChannel, patchChannel } from "../src/channels/portfolio.ts";
import { listFacts } from "../src/channels/store.ts";
import { talkInChannel } from "../src/channels/talk.ts";
import type { DocumentService } from "../src/documents/types.ts";
import type { DocumentMeta, ToolCallResponse } from "../src/voice/types.ts";

const hs: ChannelHarness[] = [];
afterEach(() => { for (const h of hs.splice(0)) h.close(); });

const doc: DocumentMeta = { id: "d1", name: "Acme contract.pdf", kind: "pdf", size: 10, pages: 2, textState: "ready", projectId: null, projectName: null, createdAt: "2026-10-12T09:00:00.000Z", textChars: 100, agreementCandidates: 2 };
const documents = {
  list: () => [doc], get: (id: string) => id === "d1" ? doc : null,
  read: (id: string) => id === "d1" ? { document: doc, text: "Deliver booking. key [REDACTED] at /Users/me/secret/file.txt", page: null, pages: 2, offset: 0, nextOffset: null } : null,
} as unknown as DocumentService;

function setup(opts: { connected?: boolean } = {}) {
  const h = channelHarness({ connected: opts.connected ?? false });
  hs.push(h);
  let clock = new Date("2026-12-18T10:00:00.000Z");
  const now = () => clock;
  const store = voiceStore(h.db, now);
  const confirms = confirmStore<PreparedAction>(now);
  const exec = createToolExecutor({ channels: h.services, documents, store, confirms, now });
  const north = createChannel(h.services, { name: "Northline", client: "Northline Advisors" });
  const north2 = createChannel(h.services, { name: "Northline Phase 3" });
  const field = createChannel(h.services, { name: "Fieldstone" });
  let n = 0;
  const call = (name: string, args: Record<string, unknown> = {}, sessionId = "s1", channelId: string | null = null, autoApprove = false) => exec.execute({ sessionId, channelId, autoApprove }, { callId: `c${++n}`, name, args });
  const out = (r: ToolCallResponse) => JSON.parse(r.output) as Record<string, unknown>;
  return { h, exec, call, out, north, north2, field, advance: (ms: number) => { clock = new Date(clock.getTime() + ms); } };
}

describe("voice tools (channels)", () => {
  it("defines the channel tool list and none of the retired tools", () => {
    const names = VOICE_TOOLS.map((t) => t.name);
    expect(new Set(names).size).toBe(names.length);
    expect(names.sort()).toEqual(["approve_session", "ask_channel", "briefing", "catch_up", "end_session", "list_channels", "list_documents", "open_page", "read_document", "tell_channel", "undo_last_update", "voice_history", "why"]);
    for (const retired of ["inbox", "clean_up", "find_noise", "undo_clean_up", "set_focus", "set_priority", "set_finish_line", "list_decisions", "whats_next", "launch_agent"]) expect(names).not.toContain(retired);
  });

  it("list_channels follows the owner's order; catch_up and ask never write; an unclear channel is asked about", async () => {
    const f = setup();
    patchChannel(f.h.services, f.field, { pinned: true });
    const list = f.out(await f.call("list_channels"));
    expect((list.channels as { name: string }[]).map((c) => c.name)).toEqual(["Fieldstone", "Northline", "Northline Phase 3"]);
    const before = f.h.db.prepare("SELECT COUNT(*) AS n FROM channel_changes").get();
    const cu = await f.call("catch_up", { channel: "fieldstone" });
    expect(cu.ok).toBe(true);
    expect(String(f.out(cu).short)).toContain("No action needed from you right now.");
    expect((await f.call("ask_channel", { channel: "Fieldstone", question: "What if we rebuilt it?" })).ok).toBe(true);
    expect(f.h.db.prepare("SELECT COUNT(*) AS n FROM channel_changes").get()).toEqual(before);
    const which = await f.call("catch_up");
    expect(which.ok).toBe(false);
    expect(f.out(which).needsChannel).toBe(true);
    const amb = await f.call("catch_up", { channel: "north" });
    expect(f.out(amb)).toMatchObject({ ambiguous: true });
    // The page's channel is the default.
    expect((await f.call("catch_up", {}, "s1", f.field)).ok).toBe(true);
  });

  it("tell_channel is confirm-gated, applies once and undo_last_update restores", async () => {
    const f = setup();
    const p = await f.call("tell_channel", { channel: "Fieldstone", text: "Jen owns the sample" });
    const o = f.out(p);
    expect(o.needsConfirmation).toBe(true);
    expect(p.card?.tone).toBe("amber");
    expect(listFacts(f.h.db, f.field)).toEqual([]);
    expect((await f.call("tell_channel", { confirmToken: o.confirmToken, userConfirmed: true }, "s2")).ok).toBe(false);
    const yes = await f.call("tell_channel", { confirmToken: o.confirmToken, userConfirmed: true, text: "SOMETHING ELSE" });
    expect(yes.ok).toBe(true);
    expect(listFacts(f.h.db, f.field).map((x) => x.text)).toEqual(["Jen owns the sample"]);
    expect((await f.call("tell_channel", { confirmToken: o.confirmToken, userConfirmed: true })).ok).toBe(false);
    const u = await f.call("undo_last_update", { channel: "Fieldstone" });
    expect(listFacts(f.h.db, f.field)).toHaveLength(1);
    const click = await f.exec.click("s1", { token: u.confirm?.token ?? "", accept: true });
    expect(click.ok).toBe(true);
    expect(listFacts(f.h.db, f.field)).toEqual([]);
    expect((await f.call("undo_last_update", { channel: "Fieldstone" })).ok).toBe(false);
  });

  it("tell_channel without a channel picks only an unambiguous name in the words; otherwise asks", async () => {
    const f = setup();
    const r = await f.call("tell_channel", { text: "the export totals still don't match" });
    expect(f.out(r)).toMatchObject({ needsChannel: true });
    const named = await f.call("tell_channel", { text: "Fieldstone wants a measurable target" });
    expect(f.out(named).needsConfirmation).toBe(true);
    expect(String(f.out(named).say)).toContain("Fieldstone");
  });

  it("approve-all applies a write at once; cancel changes nothing", async () => {
    const f = setup();
    const r = await f.call("tell_channel", { channel: "Fieldstone", text: "note A" }, "s1", null, true);
    expect(r.confirm).toBeUndefined();
    expect(f.out(r)).toMatchObject({ done: true, autoApproved: true });
    expect(listFacts(f.h.db, f.field)).toHaveLength(1);
    const p = await f.call("tell_channel", { channel: "Fieldstone", text: "note B" });
    const no = await f.call("tell_channel", { confirmToken: f.out(p).confirmToken, userConfirmed: false });
    expect(f.out(no).cancelled).toBe(true);
    expect(listFacts(f.h.db, f.field)).toHaveLength(1);
  });

  it("never speaks private notes unless the channel is named; documents are redacted; open_page builds channel links", async () => {
    const f = setup();
    await talkInChannel(f.h.services, f.field, { text: "Fieldstone budget is only 20k SECRETNOTE", medium: "text", documentId: null });
    const brief = await f.call("briefing", {});
    expect(brief.output).not.toContain("SECRETNOTE");
    const pageOnly = await f.call("ask_channel", { question: "What did I tell you that isn't in the contract?" }, "s1", f.field);
    expect(pageOnly.output).not.toContain("SECRETNOTE");
    const named = await f.call("ask_channel", { channel: "Fieldstone", question: "What did I tell you that isn't in the contract?" });
    expect(named.output).toContain("SECRETNOTE");
    const d = await f.call("read_document", { document: "acme contract" });
    expect(d.output).not.toContain("/Users/me");
    expect((await f.call("open_page", { page: "home" })).ui?.navigate).toBe("#home");
    expect((await f.call("open_page", { page: "channel", channel: "Fieldstone" })).ui?.navigate).toBe(`#channel/${f.field}`);
    expect((await f.call("open_page", { page: "focus" })).ok).toBe(false);
    expect((await f.call("end_session")).endSession).toBe(true);
    expect((await f.call("inbox")).ok).toBe(false);
  });

  it("journals by callId: a repeated call returns the stored result without re-running", async () => {
    const f = setup();
    const req = { callId: "same", name: "tell_channel", args: { channel: "Fieldstone", text: "once" } };
    const a = await f.exec.execute({ sessionId: "s1", channelId: null, autoApprove: true }, req);
    const b = await f.exec.execute({ sessionId: "s1", channelId: null, autoApprove: true }, req);
    expect(b).toEqual(a);
    expect(listFacts(f.h.db, f.field)).toHaveLength(1);
  });
});
