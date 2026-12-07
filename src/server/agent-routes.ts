import type { FastifyInstance } from "fastify";
import type { Db } from "../db/index.ts";
import { agentStore } from "../agents/store.ts";
import { AgentError } from "../agents/types.ts";

/**
 * The retired Agent desk: history only. DAVE never runs agents; coordinated execution is EZ Coder Play's, authorized by
 * the operator through Pew. Only GET routes remain (no settings, no new runs, no run actions, no delivery hand-off).
 * On startup, runs the old runtime left queued or active are closed once (idempotent).
 */
export function registerAgentHistoryRoutes(app: FastifyInstance, db: Db) {
  const store = agentStore(db);
  store.retireLeftoverRuns();
  const handle = async <T>(fn: () => T | Promise<T>, reply: { code: (code: number) => { send: (body: unknown) => unknown } }) => {
    try { return await fn(); } catch(e) { if (e instanceof AgentError) return reply.code(e.statusCode).send({ error: e.message }); throw e; }
  };
  app.get("/api/agents", async () => ({ settings: store.settings(), runs: store.list().map(r => ({ ...r, packet: null, prompt: "", nextPrompt: "" })), projects: store.projects(), retired: true as const }));
  app.get<{ Params: { id: string }; Querystring: { after?: string } }>("/api/agents/runs/:id", async (req, reply) => handle(() => {
    const after = Number(req.query.after ?? 0);
    if (!Number.isSafeInteger(after) || after < 0) throw new AgentError(400, "Invalid event cursor");
    return { run: store.read(req.params.id), events: store.events(req.params.id, after), history: store.history(req.params.id) };
  }, reply));
  app.get<{ Params: { id: string; packetId: string } }>("/api/agents/runs/:id/evidence/:packetId", async (req, reply) => handle(() => {
    const packetId = Number(req.params.packetId);
    if (!Number.isSafeInteger(packetId) || packetId < 1) throw new AgentError(400, "Invalid evidence identity");
    return store.evidence(req.params.id, packetId);
  }, reply));
  return { store };
}
