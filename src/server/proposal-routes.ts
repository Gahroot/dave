import type { FastifyInstance } from "fastify";
import type { ProposalService } from "../intel/proposals.ts";

/**
 * Objective proposals (`dave.objective-proposal/v1`) for Pew's authorization step. GET only, under the guarded
 * /api/intel prefix. DAVE describes the work; it never submits, queues or starts it.
 */
export function registerProposalRoutes(app: FastifyInstance, proposals: ProposalService): void {
  app.get("/api/intel/proposals", async () => proposals.list());
  app.get<{ Params: { id: string } }>("/api/intel/proposals/:id", async (req, reply) => {
    const p = proposals.get(req.params.id);
    return p ? p : reply.code(404).send({ error: "Unknown proposal" });
  });
}
