import type { FastifyInstance } from "fastify";
import type { IntelService } from "../intel/service.ts";
import type { LedgerService } from "../intel/ledger.ts";
import type { ReviewDirection } from "../intel/review.ts";
import { REVIEW_DEFAULT_DAYS, REVIEW_MAX_DAYS, REVIEW_MIN_DAYS } from "../intel/ledger-types.ts";

/**
 * Recommendation review (under the guarded /api/intel prefix): read-only history of the retired recommendation ledger.
 * Applying a suggestion (POST /api/intel/recommendations/suggestions/apply) is retired (docs/channels.md).
 */
export function registerReviewRoutes(app: FastifyInstance, ledger: LedgerService, intel: IntelService): void {
  const directionOf = (projectId: string): ReviewDirection | null => {
    if (!intel.knownProject(projectId)) return null;
    const d = intel.direction(projectId);
    return { priority: d.priority, updatedAt: d.updatedAt };
  };
  const report = (days: number) => ledger.reviewWith(days, directionOf);

  app.get<{ Querystring: Record<string, unknown> }>("/api/intel/recommendations/review", async (req, reply) => {
    const raw = req.query.days;
    if (raw === undefined) return report(REVIEW_DEFAULT_DAYS);
    if (typeof raw !== "string" || !/^\d{1,3}$/.test(raw)) return reply.code(400).send({ error: `days must be a whole number from ${REVIEW_MIN_DAYS} to ${REVIEW_MAX_DAYS}` });
    const days = Number(raw);
    if (days < REVIEW_MIN_DAYS || days > REVIEW_MAX_DAYS) return reply.code(400).send({ error: `days must be a whole number from ${REVIEW_MIN_DAYS} to ${REVIEW_MAX_DAYS}` });
    return report(days);
  });
}
