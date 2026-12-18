import type { FastifyInstance, FastifyReply } from "fastify";
import type { ChannelServices } from "../channels/services.ts";
import { acceptanceViews, addDecision, addEvidence, createOutcome, supersedeEvidence, undoDecision, updateOutcome } from "../channels/acceptance.ts";
import { consolidateFeedback, draftBrief, listBriefs, listFeedback, patchBrief, reviseBrief } from "../channels/briefs.ts";
import { commercialView, createEvent, createTerm, extractCommercials, updateTerm } from "../channels/commercials.ts";
import { extractAcceptance } from "../channels/work-extract.ts";
import { reviewPackage } from "../channels/work-review.ts";
import { requireChannel, WorkError } from "../channels/work-rows.ts";

type P = { id: string; outcomeId?: string; evidenceId?: string; decisionId?: string; briefId?: string; termId?: string };

/** Acceptance, evidence, decisions, review packages, feedback → goals/PRDs, commercials. Contract: src/channels/types.ts ([work] routes). */
export function registerChannelWorkRoutes(app: FastifyInstance, services: ChannelServices): void {
  const { db } = services;
  async function run<T>(reply: FastifyReply, fn: () => T | Promise<T>): Promise<T | FastifyReply> {
    try { return await fn(); } catch (error) {
      if (error instanceof WorkError) return reply.code(error.status).send({ error: error.message });
      throw error;
    }
  }
  const phases = (channelId: string) => ({ phases: acceptanceViews(db, channelId) });

  app.get<{ Params: P }>("/api/channels/:id/acceptance", (req, reply) => run(reply, () => { requireChannel(db, req.params.id); return phases(req.params.id); }));
  app.post<{ Params: P }>("/api/channels/:id/acceptance/extract", (req, reply) => run(reply, () => extractAcceptance(services, req.params.id, req.body)));
  app.post<{ Params: P }>("/api/channels/:id/outcomes", (req, reply) => run(reply, () => ({ phases: createOutcome(services, req.params.id, req.body) })));
  app.patch<{ Params: P }>("/api/channels/:id/outcomes/:outcomeId", (req, reply) => run(reply, () => ({ phases: updateOutcome(services, req.params.id, req.params.outcomeId!, req.body) })));
  app.post<{ Params: P }>("/api/channels/:id/evidence", (req, reply) => run(reply, () => ({ phases: addEvidence(services, req.params.id, req.body) })));
  app.post<{ Params: P }>("/api/channels/:id/evidence/:evidenceId/supersede", (req, reply) => run(reply, () => ({ phases: supersedeEvidence(services, req.params.id, req.params.evidenceId!) })));
  app.post<{ Params: P }>("/api/channels/:id/decisions", (req, reply) => run(reply, () => ({ phases: addDecision(services, req.params.id, req.body) })));
  app.post<{ Params: P }>("/api/channels/:id/decisions/:decisionId/undo", (req, reply) => run(reply, () => ({ phases: undoDecision(services, req.params.id, req.params.decisionId!) })));
  app.post<{ Params: P }>("/api/channels/:id/review-package", (req, reply) => run(reply, () => reviewPackage(services, req.params.id, req.body)));

  app.post<{ Params: P }>("/api/channels/:id/feedback/consolidate", (req, reply) => run(reply, () => consolidateFeedback(services, req.params.id, req.body)));
  app.get<{ Params: P }>("/api/channels/:id/feedback", (req, reply) => run(reply, () => ({ items: listFeedback(db, req.params.id) })));
  app.get<{ Params: P; Querystring: { all?: string } }>("/api/channels/:id/briefs", (req, reply) => run(reply, () => ({ briefs: listBriefs(db, req.params.id, req.query.all === "1" || req.query.all === "true") })));
  app.post<{ Params: P }>("/api/channels/:id/briefs", (req, reply) => run(reply, () => draftBrief(services, req.params.id, req.body)));
  app.patch<{ Params: P }>("/api/channels/:id/briefs/:briefId", (req, reply) => run(reply, () => patchBrief(services, req.params.id, req.params.briefId!, req.body)));
  app.post<{ Params: P }>("/api/channels/:id/briefs/:briefId/revise", (req, reply) => run(reply, () => reviseBrief(services, req.params.id, req.params.briefId!, req.body)));

  app.get<{ Params: P }>("/api/channels/:id/commercials", (req, reply) => run(reply, () => commercialView(db, req.params.id, services.now())));
  app.post<{ Params: P }>("/api/channels/:id/commercials/terms", (req, reply) => run(reply, () => createTerm(services, req.params.id, req.body)));
  app.patch<{ Params: P }>("/api/channels/:id/commercials/terms/:termId", (req, reply) => run(reply, () => updateTerm(services, req.params.id, req.params.termId!, req.body)));
  app.post<{ Params: P }>("/api/channels/:id/commercials/events", (req, reply) => run(reply, () => createEvent(services, req.params.id, req.body)));
  app.post<{ Params: P }>("/api/channels/:id/commercials/extract", (req, reply) => run(reply, () => extractCommercials(services, req.params.id, req.body)));
}
