/** Pure helpers for the app's atmosphere: greetings, moods, UI preferences and celebration copy. */
import type { DaveMood } from "../mascot/types.ts";

export type MotionPref = "full" | "calm";
export type UiPrefs = Readonly<{ sounds: boolean; motion: MotionPref }>;
export const DEFAULT_PREFS: UiPrefs = { sounds: false, motion: "full" };
export const PREFS_KEY = "dave.ui-prefs";

/** Duration/easing tokens; mirrors the --motion-* custom properties in styles.css. */
export const MOTION = {
  fast: 120, base: 200, slow: 360, celebrate: 1100,
  easeOut: "cubic-bezier(.22, 1, .36, 1)", spring: "cubic-bezier(.34, 1.56, .64, 1)",
} as const;

/** Parses stored JSON leniently; anything unknown falls back to the defaults (sounds off, full motion). */
export function parsePrefs(raw: string | null | undefined): UiPrefs {
  if (!raw) return DEFAULT_PREFS;
  let value: unknown;
  try { value = JSON.parse(raw); } catch { return DEFAULT_PREFS; }
  if (typeof value !== "object" || value === null) return DEFAULT_PREFS;
  const v = value as Record<string, unknown>;
  return { sounds: v.sounds === true, motion: v.motion === "calm" ? "calm" : "full" };
}

/** First word of the first name alias, if it looks like a name. */
export function firstName(aliases: readonly string[] | undefined): string | null {
  const word = aliases?.find(a => a.trim())?.trim().split(/\s+/)[0] ?? "";
  return /^[\p{L}][\p{L}'-]{0,23}$/u.test(word) ? word : null;
}

export function greetingFor(hour: number, name: string | null = null): string {
  const part = hour < 5 ? "Late one" : hour < 12 ? "Morning" : hour < 18 ? "Afternoon" : "Evening";
  return name ? `${part}, ${name}` : part === "Late one" ? "Late one tonight" : `Good ${part.toLowerCase()}`;
}

/** DAVE's resting mood for the hour: sleepy from 23:00 to 05:00. */
export function restingMood(hour: number): DaveMood {
  return hour >= 23 || hour < 5 ? "sleepy" : "idle";
}

export function restingLine(hour: number): string {
  if (hour >= 23 || hour < 5) return "Yawning. Don't stay up too late.";
  if (hour < 12) return "Fresh coffee, fresh list.";
  if (hour < 18) return "Keeping an eye on things.";
  return "Wrapping up the day with you.";
}

export type CelebrationKind = "inbox" | "cleanup" | "focus" | "generic";
const LINES: Record<CelebrationKind, readonly string[]> = {
  inbox: ["One less thing. Nice.", "Handled. DAVE approves.", "Off the list it goes."],
  cleanup: ["Tidy. DAVE likes tidy.", "Less noise already.", "Swept clean."],
  focus: ["Progress! Step marked.", "Closer to the finish line.", "That one counts."],
  generic: ["Done. Nice work.", "Nicely done."],
};

/** Deterministic pick, so tests and screenshots are stable. */
export function celebrationLine(kind: CelebrationKind, seed: number): string {
  const lines = LINES[kind];
  return lines[Math.abs(Math.trunc(seed)) % lines.length] ?? "Done.";
}
