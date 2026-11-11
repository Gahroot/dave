import type { CelebrationKind } from "./model.ts";

export const CELEBRATE_EVENT = "dave:celebrate";
export type CelebrateDetail = { kind: CelebrationKind; line?: string };

/** Ask the shell for a short celebration: DAVE's happy toast, a sparkle burst, a chime when sounds are on. */
export function celebrate(kind: CelebrationKind, line?: string): void {
  window.dispatchEvent(new CustomEvent<CelebrateDetail>(CELEBRATE_EVENT, { detail: { kind, line } }));
}
