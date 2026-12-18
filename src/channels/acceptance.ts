import type { Db } from "../db/index.ts";
import type { AcceptanceCount } from "./types.ts";

/**
 * Acceptance counts per phase for one channel (verification and client acceptance kept separate).
 * Used by the portfolio card and the understanding. Owned by the acceptance work; this is the agreed signature.
 */
export function acceptanceCounts(_db: Db, _channelId: string): AcceptanceCount[] {
  return [];
}
