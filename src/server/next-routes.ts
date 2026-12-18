import type { FastifyInstance, FastifyReply } from "fastify";
import { NextError, type NextService } from "../intel/next.ts";
import { BRIEFING_CALLERS, type BriefingCaller } from "../intel/next-types.ts";

const ISO_DATE = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2}))?$/;
const bad = (message = "Invalid request"): never => { throw new NextError(400, message); };

function isoDate(v: unknown): string {
  if (typeof v !== "string" || !ISO_DATE.test(v) || !Number.isFinite(Date.parse(v))) return bad("Invalid date");
  const d = v.slice(0, 10);
  if (new Date(`${d}T00:00:00Z`).toISOString().slice(0, 10) !== d) return bad("Invalid date");
  return v;
}

/**
 * Pew2's read-only briefing feed, under the guarded /api/intel prefix. Prepared next actions (GET /api/intel/next) and
 * acting on them (POST /api/intel/next/:id/act) are retired (docs/channels.md).
 */
export function registerNextRoutes(app: FastifyInstance, next: Pick<NextService, "briefing">): void {
  function fail(error: unknown, reply: FastifyReply) {
    if (error instanceof NextError) return reply.code(error.statusCode).send({ error: error.message });
    throw error;
  }

  app.get<{ Querystring: Record<string, unknown> }>("/api/intel/briefing", async (req, reply) => {
    try {
      const q = req.query ?? {};
      if (Object.keys(q).some((k) => k !== "since" && k !== "caller")) bad();
      const since = q.since === undefined ? undefined : isoDate(q.since);
      let caller: BriefingCaller | undefined;
      if (q.caller !== undefined) {
        caller = BRIEFING_CALLERS.find((c) => c === q.caller);
        if (!caller) bad("caller must be pew, voice or ui");
      }
      return next.briefing({ since, caller });
    } catch (e) { return fail(e, reply); }
  });
}
