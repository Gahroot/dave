import { afterEach, describe, expect, it } from "vitest";
import { channelHarness, type ChannelHarness } from "./channels-fixture.ts";
import { CONTEXT_MAX_CHARS, pageChannelId, voiceContext } from "../src/voice/context.ts";
import { createChannel } from "../src/channels/portfolio.ts";
import { talkInChannel } from "../src/channels/talk.ts";
import { voiceInstructions } from "../src/voice/instructions.ts";

const hs: ChannelHarness[] = [];
afterEach(() => { for (const h of hs.splice(0)) h.close(); });

describe("voiceContext", () => {
  it("lists channels in the owner's order, bounded and speakable, without private notes", async () => {
    const h = channelHarness({ connected: false }); hs.push(h);
    const ids: string[] = [];
    for (let i = 0; i < 14; i++) ids.push(createChannel(h.services, { name: `Client ${i} https://example.com/x` }));
    await talkInChannel(h.services, ids[3]!, { text: "PRIVATE BUDGET NOTE /Users/me/secret/a.txt", medium: "voice", documentId: null });
    const text = voiceContext({ channels: h.services, lastSummary: () => "Talked about Client 1." }, { route: `#channel/${ids[2]}`, projectId: null }, new Date("2026-12-18T09:00:00Z"));
    expect(text.length).toBeLessThanOrEqual(CONTEXT_MAX_CHARS);
    expect(text).toContain("Today is 2026-12-18");
    expect(text).toContain("looking at the Client 2");
    expect(text).not.toContain("https://");
    expect(text).not.toContain("PRIVATE BUDGET NOTE");
    expect(text).toContain("Last voice session");
    expect(text.indexOf("- Client 2")).toBeLessThan(text.indexOf("- Client 0"));
    expect(pageChannelId(h.services, { route: "#home", projectId: ids[1]! })).toBe(ids[1]);
    expect(pageChannelId(h.services, { route: "#home", projectId: "p1" })).toBeNull();
  });

  it("says when there are no channels; instructions are channel-first", () => {
    const h = channelHarness(); hs.push(h);
    expect(voiceContext({ channels: h.services, lastSummary: () => null }, { route: "#home", projectId: null }, new Date())).toContain("no channels yet");
    const ins = voiceInstructions("CTX", { greeting: true });
    expect(ins).toContain("tell_channel");
    expect(ins).not.toContain("clean_up");
    expect(ins.endsWith("CTX")).toBe(true);
  });
});
