/**
 * The scan snapshot Diagnostics needs (source read failures and coverage).
 * GET /api/portfolio, re-read every 60 s while visible; POST /api/refresh forces a rescan.
 * The owner's working portfolio is the channel list (GET /api/channels), not this.
 */
import type { Portfolio } from "../../../src/shared/types.ts";
import { useResource, type Resource } from "./useResource";

export function usePortfolio(): Resource<Portfolio> {
  return useResource<Portfolio>("/api/portfolio", { pollMs: 60_000 });
}
