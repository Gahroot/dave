import type { FastifyInstance } from "fastify";
import type { ChannelServices } from "../channels/services.ts";

/** Acceptance, evidence, decisions, review packages, feedback → goals/PRDs, commercials. Contract: src/channels/types.ts ([work] routes). */
export function registerChannelWorkRoutes(_app: FastifyInstance, _services: ChannelServices): void {
  // Implemented by the acceptance/briefs/commercials work.
}
