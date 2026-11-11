import { describe, expect, it } from "vitest";
import { celebrationLine, DEFAULT_PREFS, firstName, greetingFor, parsePrefs, restingMood } from "../src/ui/atmosphere/model.ts";

describe("atmosphere model", () => {
  it("greets by hour, with or without a name", () => {
    expect(greetingFor(8, "Nolan")).toBe("Morning, Nolan");
    expect(greetingFor(14)).toBe("Good afternoon");
    expect(greetingFor(20, "Nolan")).toBe("Evening, Nolan");
    expect(greetingFor(2)).toBe("Late one tonight");
  });
  it("gets sleepy late at night only", () => {
    expect(restingMood(23)).toBe("sleepy");
    expect(restingMood(4)).toBe("sleepy");
    expect(restingMood(5)).toBe("idle");
    expect(restingMood(22)).toBe("idle");
  });
  it("parses preferences leniently with sounds off by default", () => {
    expect(parsePrefs(null)).toEqual(DEFAULT_PREFS);
    expect(parsePrefs("not json")).toEqual(DEFAULT_PREFS);
    expect(parsePrefs('{"sounds":"yes","motion":"wild"}')).toEqual({ sounds: false, motion: "full" });
    expect(parsePrefs('{"sounds":true,"motion":"calm"}')).toEqual({ sounds: true, motion: "calm" });
  });
  it("takes a plausible first name from aliases", () => {
    expect(firstName(["  Nolan Smith", "N"])).toBe("Nolan");
    expect(firstName(["", "Zoë"])).toBe("Zoë");
    expect(firstName(["nolan@example.com"])).toBeNull();
    expect(firstName(undefined)).toBeNull();
  });
  it("picks celebration copy deterministically", () => {
    expect(celebrationLine("inbox", 0)).toBe(celebrationLine("inbox", 3));
    expect(celebrationLine("cleanup", -1)).toBeTruthy();
  });
});
