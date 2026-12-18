import type { FastifyInstance, FastifyReply } from "fastify";
import { IntelError, type IntelService } from "../intel/service.ts";
import { strictObject } from "./provider-routes.ts";

const bad = (message = "Invalid request"): never => { throw new IntelError("invalid", message); };
const ID = /^[a-f0-9]{16}$/;
const PROJECT = /^[A-Za-z0-9._:-]{1,128}$/;

/**
 * What is left of the old delivery plan (docs/channels.md). Every write route that maintained the competing plan
 * (outcome, schedule, steps, demo, tasks/sent, finish-line, items, verify, reopen, proposal accept/reject, direction,
 * notes, brief filing, reconcile) and GET /api/intel/focus are retired. Its history stays readable; its tables are kept.
 */
export function registerIntelRoutes(app: FastifyInstance, intel: IntelService) {
  function fail(error: unknown, reply: FastifyReply) {
    if (error instanceof IntelError) return reply.code(error.code === "not-found" ? 404 : error.code === "conflict" ? 409 : 400).send({ error: error.message });
    throw error;
  }
  const project = (id: string): string => (PROJECT.test(id) ? id : bad("Invalid project id"));
  const hex = (id: string): string => (ID.test(id) ? id : bad("Invalid id"));

  /** Read-only history of one project's old plan. */
  app.get<{ Params: { id: string } }>("/api/intel/projects/:id", async (req, reply) => {
    try { return intel.projectIntel(project(req.params.id)); } catch (e) { return fail(e, reply); }
  });

  /** Forgetting something DAVE remembered (the voice memory list) stays possible: deleting is a privacy control. */
  app.post<{ Params: { id: string } }>("/api/intel/notes/:id/delete", async (req, reply) => {
    try {
      const id = hex(req.params.id);
      try { strictObject(req.body ?? {}, []); } catch { bad(); }
      intel.deleteDirectionNote(id);
      return { ok: true };
    } catch (e) { return fail(e, reply); }
  });

  /** The coding brief behind an objective proposal (read-only; Pew reads it next to /api/intel/proposals). */
  app.get<{ Params: { id: string } }>("/api/intel/objectives/:id/brief", async (req, reply) => {
    try {
      const id = hex(req.params.id);
      if (!intel.objectiveExists(id)) throw new IntelError("not-found", "Unknown objective");
      const brief = intel.brief(id);
      if (brief === null) throw new IntelError("not-found", "This objective needs a human step; there is no coding brief");
      return { brief };
    } catch (e) { return fail(e, reply); }
  });
}
