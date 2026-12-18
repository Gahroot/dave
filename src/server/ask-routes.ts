import type { FastifyInstance, FastifyReply } from "fastify";
import { strictObject } from "./provider-routes.ts";
import { AskError, type AskService } from "../ask/service.ts";

type Params = { id: string };

/**
 * Ask meetings. Every route sits under /api/ask, so the request guard applies origin,
 * CSRF, body-size and no-echo error handling. Answers stream as NDJSON. Routes never
 * return whole transcripts: only the excerpts an answer used.
 */
export function registerAskRoutes(app: FastifyInstance, service: AskService): void {
  const handle = async (reply: FastifyReply, fn: () => unknown): Promise<unknown> => {
    try { return await fn(); }
    catch (e) { if (e instanceof AskError) return reply.code(e.statusCode).send({ error: e.message }); throw e; }
  };

  app.get("/api/ask/status", async () => service.status());
  app.get("/api/ask/facets", async () => service.facets());
  app.get<{ Querystring: { q?: string; limit?: string } }>("/api/ask/people", async (req) => ({ people: service.people(req.query.q, req.query.limit) }));
  app.get<{ Querystring: { q?: string; limit?: string } }>("/api/ask/meetings", async (req) => ({ meetings: service.meetings(req.query.q, req.query.limit) }));
  app.post("/api/ask/scope", async (req, reply) => {
    strictObject(req.body, [], ["filter"]);
    const { filter } = req.body;
    return handle(reply, () => service.scope(filter));
  });

  app.get("/api/ask/threads", async () => ({ threads: service.threads() }));
  app.post("/api/ask/threads", async (req, reply) => {
    strictObject(req.body, [], ["title", "filter"]);
    const body = req.body;
    return handle(reply, () => service.createThread(body));
  });
  app.get<{ Params: Params }>("/api/ask/threads/:id", async (req, reply) => handle(reply, () => service.thread(req.params.id)));
  app.post<{ Params: Params }>("/api/ask/threads/:id", async (req, reply) => {
    strictObject(req.body, [], ["title", "filter", "pinned"]);
    const body = req.body;
    return handle(reply, () => service.updateThread(req.params.id, body));
  });
  app.post<{ Params: Params }>("/api/ask/threads/:id/delete", async (req, reply) => {
    strictObject(req.body, []);
    return handle(reply, () => { service.deleteThread(req.params.id); return { ok: true }; });
  });
  app.post<{ Params: Params }>("/api/ask/threads/:id/cancel", async (req, reply) => {
    strictObject(req.body, []);
    return handle(reply, () => { service.cancel(req.params.id); return { ok: true }; });
  });

  app.post<{ Params: Params }>("/api/ask/threads/:id/messages", async (req, reply) => {
    strictObject(req.body, ["text"], ["mode", "filter", "reconcile", "attachments"]);
    const body = req.body;
    // Validation errors answer as plain JSON; once the answer starts, everything streams.
    let open = false;
    let closed = false;
    reply.raw.on("close", () => { closed = true; });
    const write = (line: unknown): void => {
      if (closed || reply.raw.writableEnded) return;
      if (!open) {
        open = true;
        reply.hijack();
        reply.raw.writeHead(200, { ...reply.getHeaders() as Record<string, string>, "content-type": "application/x-ndjson; charset=utf-8", "x-accel-buffering": "no" });
      }
      reply.raw.write(`${JSON.stringify(line)}\n`);
    };
    try {
      // A closed browser tab does not stop the answer: it is saved and shows on reload.
      await service.ask(req.params.id, body, write);
    } catch (e) {
      if (!open) {
        if (e instanceof AskError) return reply.code(e.statusCode).send({ error: e.message });
        throw e;
      }
      write({ type: "error", error: "Something went wrong while answering.", message: null });
    }
    if (open && !reply.raw.writableEnded) reply.raw.end();
    return reply;
  });

  app.get("/api/ask/collections", async () => ({ collections: service.collections() }));
  app.post("/api/ask/collections", async (req, reply) => {
    strictObject(req.body, ["name"], ["description", "filter", "recordingIds"]);
    const body = req.body;
    return handle(reply, () => service.saveCollection(null, body));
  });
  app.post<{ Params: Params }>("/api/ask/collections/:id", async (req, reply) => {
    strictObject(req.body, [], ["name", "description", "filter", "recordingIds"]);
    const body = req.body;
    return handle(reply, () => service.saveCollection(req.params.id, body));
  });
  app.post<{ Params: Params }>("/api/ask/collections/:id/delete", async (req, reply) => {
    strictObject(req.body, []);
    return handle(reply, () => { service.deleteCollection(req.params.id); return { ok: true }; });
  });

  app.post("/api/ask/export", async (req, reply) => {
    strictObject(req.body, ["kind", "id", "format"], ["title"]);
    const body = req.body;
    return handle(reply, () => service.exportDocument(body));
  });
  app.post("/api/ask/exports/open", async (req, reply) => {
    strictObject(req.body, ["name"], ["reveal"]);
    const body = req.body;
    return handle(reply, async () => { await service.openExport(body); return { ok: true }; });
  });

  app.get("/api/ask/findings", async () => ({ findings: service.findings() }));
  app.post("/api/ask/findings", async (req, reply) => {
    strictObject(req.body, ["title"], ["body", "messageId", "tags"]);
    const body = req.body;
    return handle(reply, () => service.saveFinding(null, body));
  });
  app.post<{ Params: Params }>("/api/ask/findings/:id", async (req, reply) => {
    strictObject(req.body, [], ["title", "body", "tags"]);
    const body = req.body;
    return handle(reply, () => service.saveFinding(req.params.id, body));
  });
  app.post<{ Params: Params }>("/api/ask/findings/:id/delete", async (req, reply) => {
    strictObject(req.body, []);
    return handle(reply, () => { service.deleteFinding(req.params.id); return { ok: true }; });
  });
}
