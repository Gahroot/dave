import { describe, expect, it } from "vitest";
import { channelLink, homeLink, legacyRedirect, libraryLink, parseRoute, routeLink, safeReturn, settingsLink } from "../src/ui/navigation.ts";

const ch = "ch-0123456789abcdef01234567";

describe("workspace navigation", () => {
  it("has five destinations and defaults to home", () => {
    expect(parseRoute("").destination).toBe("home");
    for (const d of ["home", "library", "settings", "voice"]) expect(parseRoute(`#${d}`).destination).toBe(d);
    expect(parseRoute(`#channel/${ch}`)).toMatchObject({ destination: "channel", channelId: ch, view: "overview", invalidSelection: false });
  });
  it("redirects every retired destination", () => {
    for (const old of ["#focus", "#queue?item=x", "#projects?id=a", "#cleanup?bucket=old_asks", "#delivery", "#agents/12345678-1234-1234-1234-123456789abc", "", "#nonsense"]) expect(legacyRedirect(old)).toBe("#home");
    expect(legacyRedirect("#meetings")).toBe("#library?section=meetings");
    expect(legacyRedirect("#meetings?section=asks&rec=42")).toBe("#library?section=meetings&rec=42");
    expect(legacyRedirect("#meetings?section=instructions")).toBe("#library?section=meetings&view=instructions");
    expect(legacyRedirect("#meetings?rec=4x")).toBe("#library?section=meetings");
    expect(legacyRedirect("#connections")).toBe("#settings");
    expect(legacyRedirect("#issues")).toBe("#settings?section=diagnostics");
    for (const current of ["#home", `#channel/${ch}`, "#library", "#settings", "#voice"]) expect(legacyRedirect(current)).toBeNull();
  });
  it("validates channel ids and views", () => {
    expect(parseRoute(channelLink(ch, "acceptance"))).toMatchObject({ channelId: ch, view: "acceptance" });
    expect(parseRoute(`#channel/${ch}?view=secret`).view).toBe("overview");
    for (const bad of ["ch-XYZ", "../etc", `${ch}0`, ""]) expect(parseRoute(`#channel/${bad}`)).toMatchObject({ channelId: null, invalidSelection: true });
    expect(channelLink(ch)).toBe(`#channel/${ch}`);
    expect(parseRoute(channelLink(ch, "sources", { setup: true }))).toMatchObject({ view: "sources", setup: true });
    expect(routeLink("channel", { view: "work" }, ch)).toBe(`#channel/${ch}?view=work`);
  });
  it("keeps home filters in the URL and ignores unknown values", () => {
    const link = homeLink({ group: "Clients", stage: "acceptance", needsMe: true, upcoming: true, waitingOnClient: true });
    expect(parseRoute(link).filters).toEqual({ group: "Clients", stage: "acceptance", needsMe: true, upcoming: true, waitingOnClient: true, archived: false });
    expect(parseRoute("#home?stage=bogus&needs=yes").filters).toMatchObject({ stage: null, needsMe: false });
    expect(homeLink()).toBe("#home");
    expect(parseRoute(homeLink({ archived: true })).filters.archived).toBe(true);
  });
  it("validates library sections, recording ids and settings sections", () => {
    expect(parseRoute(libraryLink("meetings", { rec: "123" }))).toMatchObject({ section: "meetings", rec: "123" });
    expect(parseRoute("#library?section=meetings&rec=12a")).toMatchObject({ rec: null, invalidSelection: true });
    expect(parseRoute("#library?section=bogus").section).toBe("search");
    expect(parseRoute(libraryLink("search", { q: "export totals" })).q).toBe("export totals");
    expect(parseRoute(settingsLink("diagnostics")).settings).toBe("diagnostics");
  });
  it("accepts only current internal return targets and strips unknown fields", () => {
    for (const value of ["https://example.org", "//example.org", "javascript:alert(1)", "#queue", "#channel/bad"]) expect(safeReturn(value)).toBeNull();
    expect(safeReturn(`#channel/${ch}?view=work&prompt=private`)).toBe(`#channel/${ch}?view=work`);
    expect(safeReturn("#home?needs=1&x=1")).toBe("#home?needs=1");
  });
});
