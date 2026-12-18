import { describe, expect, it } from "vitest";
import {
  base64UrlToBase64, bytesToBase64, dockHidden, documentSummary, imageDataUri, isTabPath, levelsFromStats, mimeOf,
  phonePageContext, phonePathToWebRoute, unavailableReason, webRouteToPhoneHref,
} from "../mobile/src/features/voice/model.ts";
import type { DocumentMeta } from "../src/voice/types.ts";

// The server's page-context route check (src/server/voice-routes.ts).
const SERVER_ROUTE = /^#?[a-z]*([?/][\w=&%./-]*)?$/i;
const CH = "ch-0123456789abcdef01234567";

describe("phonePathToWebRoute", () => {
  const cases: [string, Record<string, string>, string][] = [
    ["/", {}, "#home"],
    [`/channel/${CH}`, {}, `#channel/${CH}`],
    ["/channel/not-an-id", {}, "#home"],
    ["/meetings", {}, "#library?section=meetings"],
    ["/meetings", { section: "asks" }, "#library?section=meetings"],
    ["/meetings/instructions", {}, "#library?section=meetings&view=instructions"],
    ["/meetings/12345", {}, "#library?section=meetings&rec=12345"],
    ["/meetings/bad", {}, "#library?section=meetings"],
    ["/voice", {}, "#voice"],
    ["/connections", {}, "#settings"],
    ["/issues", {}, "#settings?section=diagnostics"],
    ["/more", {}, "#settings"],
    ["/settings", {}, "#settings"],
    ["/pair", {}, "#settings"],
    // Retired phone screens no longer exist; anything unknown reports home.
    ["/focus/p1", {}, "#home"],
    ["/queue", {}, "#home"],
    ["/project/p2", {}, "#home"],
    ["/a/b/c", {}, "#home"],
  ];
  it.each(cases)("%s %j → %s", (path, params, hash) => {
    expect(phonePathToWebRoute(path, params)).toBe(hash);
    expect(SERVER_ROUTE.test(hash)).toBe(true);
  });
  it("ignores group segments", () => {
    expect(phonePathToWebRoute("/(tabs)")).toBe("#home");
    expect(phonePathToWebRoute("/(tabs)/meetings")).toBe("#library?section=meetings");
    expect(phonePathToWebRoute("/(tabs)/voice")).toBe("#voice");
  });
});

describe("phonePageContext", () => {
  it("names the destination like the web, with the channel id after it", () => {
    expect(phonePageContext("/")).toEqual({ route: "home", projectId: null });
    expect(phonePageContext(`/channel/${CH}`)).toEqual({ route: `channel/${CH}`, projectId: null });
    expect(phonePageContext("/meetings/42")).toEqual({ route: "library", projectId: null });
    expect(phonePageContext("/more")).toEqual({ route: "settings", projectId: null });
  });
});

describe("webRouteToPhoneHref", () => {
  const cases: [string, string | null][] = [
    ["#home", "/(tabs)"],
    ["#home?needs=1", "/(tabs)"],
    [`#channel/${CH}`, `/channel/${CH}`],
    [`#channel/${CH}?view=acceptance`, `/channel/${CH}`],
    ["#channel/nope", "/(tabs)"],
    ["#library", "/(tabs)/meetings"],
    ["#library?section=ask", "/(tabs)/meetings"],
    ["#library?section=meetings", "/(tabs)/meetings"],
    ["#library?section=meetings&rec=777", "/meetings/777"],
    ["#library?section=meetings&view=instructions", "/meetings/instructions"],
    ["#settings", "/(tabs)/more"],
    ["#settings?section=diagnostics", "/issues"],
    ["#voice", "/voice"],
    // Old links open their replacement (docs/channels.md).
    ["#focus", "/(tabs)"],
    ["#focus?project=p1", "/(tabs)"],
    ["#queue?item=x", "/(tabs)"],
    ["#projects?id=p2&tab=delivery", "/(tabs)"],
    ["#cleanup?bucket=old_asks", "/(tabs)"],
    ["#delivery", "/(tabs)"],
    ["#agents/0123abcd-0123-4567-89ab-0123456789ab", "/(tabs)"],
    ["#meetings", "/(tabs)/meetings"],
    ["#meetings?rec=777", "/meetings/777"],
    ["#meetings?section=instructions", "/meetings/instructions"],
    ["#ask", "/(tabs)/meetings"],
    ["#connections", "/(tabs)/more"],
    ["#issues", "/issues"],
    ["#nowhere", "/(tabs)"],
    ["https://evil.example", null],
    ["home", null],
  ];
  it.each(cases)("%s → %s", (hash, href) => expect(webRouteToPhoneHref(hash)).toBe(href));

  it("round-trips the phone's own screens", () => {
    for (const path of [`/channel/${CH}`, "/meetings/12", "/meetings/instructions", "/issues", "/voice"]) {
      expect(webRouteToPhoneHref(phonePathToWebRoute(path))).toBe(path);
    }
  });
});

describe("dock placement", () => {
  it("hides on voice and pairing, floats above tabs", () => {
    expect(dockHidden("/voice")).toBe(true);
    expect(dockHidden("/pair")).toBe(true);
    expect(dockHidden("/")).toBe(false);
    expect(isTabPath("/")).toBe(true);
    expect(isTabPath("/meetings")).toBe(true);
    expect(isTabPath("/voice")).toBe(true);
    expect(isTabPath("/more")).toBe(true);
    expect(isTabPath("/meetings/12")).toBe(false);
    expect(isTabPath(`/channel/${CH}`)).toBe(false);
  });
});

describe("levelsFromStats", () => {
  it("reads mic from media-source and DAVE from inbound-rtp", () => {
    expect(levelsFromStats([
      { type: "media-source", kind: "audio", audioLevel: 0.25 },
      { type: "inbound-rtp", kind: "audio", audioLevel: 0.5 },
      { type: "inbound-rtp", kind: "video", audioLevel: 0.9 },
      { type: "candidate-pair" },
    ])).toEqual({ input: 0.25, output: 0.5 });
  });
  it("falls back to legacy track stats and clamps", () => {
    expect(levelsFromStats([
      { type: "track", kind: "audio", remoteSource: true, audioLevel: 3 },
      { type: "track", kind: "audio", remoteSource: false, audioLevel: 0.1 },
    ])).toEqual({ input: 0.1, output: 1 });
    expect(levelsFromStats([])).toEqual({ input: 0, output: 0 });
    expect(levelsFromStats([null, "x", { type: "inbound-rtp", kind: "audio", audioLevel: Number.NaN }])).toEqual({ input: 0, output: 0 });
  });
});

describe("bytes and display", () => {
  it("encodes base64 like Buffer", () => {
    for (const s of ["", "a", "ab", "abc", "hello world!", "\u00ff\u00fe"]) {
      const bytes = new TextEncoder().encode(s);
      expect(bytesToBase64(bytes)).toBe(Buffer.from(bytes).toString("base64"));
    }
    expect(base64UrlToBase64("-_8")).toBe("+/8=");
  });
  it("builds image data URIs only for images", () => {
    expect(imageDataUri({ base64url: "AQ", contentType: "image/png" })).toBe("data:image/png;base64,AQ==");
    expect(imageDataUri({ base64url: "AQ", contentType: "application/pdf" })).toBeNull();
  });
  it("guesses MIME types", () => {
    expect(mimeOf("a.PDF")).toBe("application/pdf");
    expect(mimeOf("a.jpg")).toBe("image/jpeg");
    expect(mimeOf("a.bin", "Image/PNG")).toBe("image/png");
    expect(mimeOf("noext")).toBe("application/octet-stream");
  });
  it("summarises documents like the web card", () => {
    const doc = { id: "d1", name: "x.pdf", kind: "pdf", size: 1, pages: 2, textState: "ready", projectId: null, projectName: null, createdAt: "", textChars: 0, agreementCandidates: 0 } satisfies DocumentMeta;
    expect(documentSummary(doc, false)).toBe("PDF · 2 pages · text read");
    expect(documentSummary({ ...doc, kind: "image", pages: null, textState: "pending" }, true)).toBe("IMAGE · reading text… · image sent");
  });
  it("reads voice unavailable reasons", () => {
    expect(unavailableReason({ reason: "not_connected" })).toBe("not_connected");
    expect(unavailableReason({ reason: "token leaked" })).toBeNull();
  });
});
