import type { FastifyInstance } from "fastify";
import type { ChannelServices } from "../channels/services.ts";

/** Channel core routes (portfolio, setup, sources, talk, ask, facts, undo, reminders, briefing, history, legacy). Contract: src/channels/types.ts. */
export function registerChannelRoutes(_app: FastifyInstance, _services: ChannelServices): void {
  // Implemented by the channel-core work.
}
