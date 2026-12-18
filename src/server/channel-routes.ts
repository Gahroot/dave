import type { FastifyInstance, FastifyReply } from "fastify";
import type { ChannelServices } from "../channels/services.ts";
import { ask } from "../channels/ask.ts";
import { briefing } from "../channels/briefing.ts";
import { addPhase, addReminder, patchFact, patchPhase, patchReminder, undo } from "../channels/edits.ts";
import { searchHistory } from "../channels/history.ts";
import { importLegacy, legacyPreview } from "../channels/legacy.ts";
import { channelDetail, createChannel, home, markViewed, patchChannel, pausePreview, reorder, type ChannelInput } from "../channels/portfolio.ts";
import { review } from "../channels/review.ts";
import { addSources, catalog, impact, moveSource, parseSourceItems, patchSource, removeSource } from "../channels/sources.ts";
import { ChannelError, body, oneOf, optDate, optText, requireChannel, text } from "../channels/store.ts";
import { assign, parseTalk, talk, talkInChannel } from "../channels/talk.ts";
import { isId, SOURCE_ROLES, STAGES, type FactStatus, type Party, type PhaseStatus, type TalkResponse } from "../channels/types.ts";

type P = { id: string; sourceId?: string; factId?: string; changeId?: string; phaseId?: string; reminderId?: string; entryId?: string };
const PARTIES: readonly Party[] = ["me", "client", "third_party", "unknown"];
const FACT_STATUSES: readonly FactStatus[] = ["current", "superseded", "retracted", "dismissed", "future_phase", "resolved"];
const PHASE_STATUSES: readonly PhaseStatus[] = ["active", "exploratory", "on_hold", "closed"];
const flag = (v: unknown) => v === "1" || v === "true";
const bool = (v: unknown, name: string) => { if (typeof v !== "boolean") throw new ChannelError(400, `Invalid ${name}`); return v; };
function channelId(v: string | undefined): string {
  if (!isId("channel", v)) throw new ChannelError(404, "Unknown channel");
  return v;
}

/** Owner-editable channel fields, shared by create and patch. */
function channelFields(o: Record<string, unknown>): ChannelInput {
  const out: ChannelInput = {};
  if (o.name !== undefined) out.name = text(o.name, 120, "name");
  if (o.client !== undefined) out.client = optText(o.client, 120, "client");
  if (o.kind !== undefined) out.kind = oneOf(o.kind, ["client", "internal"] as const, "kind");
  if (o.purpose !== undefined) out.purpose = optText(o.purpose, 4000, "purpose");
  if (o.group !== undefined) out.group = optText(o.group, 80, "group");
  if (o.pinned !== undefined) out.pinned = bool(o.pinned, "pinned");
  if (o.state !== undefined) out.state = oneOf(o.state, ["active", "paused", "archived"] as const, "state");
  return out;
}

/** Channel core routes (portfolio, setup, sources, talk, ask, facts, undo, reminders, briefing, history, legacy). Contract: src/channels/types.ts. */
export function registerChannelRoutes(app: FastifyInstance, services: ChannelServices): void {
  async function run<T>(reply: FastifyReply, fn: () => T | Promise<T>): Promise<T | FastifyReply> {
    try { return await fn(); } catch (error) {
      if (error instanceof ChannelError) return reply.code(error.status).send({ error: error.message });
      throw error;
    }
  }
  const detail = (id: string, all = false) => channelDetail(services, id, all);
  const talkResponse = (r: Awaited<ReturnType<typeof talk>>): TalkResponse =>
    r.needsChannel ? r : { needsChannel: false, entry: r.entry, effect: r.effect, detail: detail(r.channelId) };

  app.get<{ Querystring: { archived?: string } }>("/api/channels", (req, reply) => run(reply, () => home(services, { archived: req.query.archived === "1" })));
  app.post("/api/channels", (req, reply) => run(reply, () => {
    const o = body(req.body, ["name", "client", "kind", "purpose", "group"], ["name"]);
    const input = channelFields(o);
    return detail(createChannel(services, { ...input, name: input.name ?? "" }));
  }));
  app.post("/api/channels/order", (req, reply) => run(reply, () => {
    const o = body(req.body, ["ids"], ["ids"]);
    if (!Array.isArray(o.ids) || o.ids.length > 500 || !o.ids.every((x) => isId("channel", x))) throw new ChannelError(400, "Invalid order");
    reorder(services, o.ids as string[]);
    return home(services);
  }));
  app.get<{ Querystring: { q?: string } }>("/api/channels/catalog", (req, reply) => run(reply, () => {
    const q = req.query.q ?? "";
    if (typeof q !== "string" || q.length > 200) throw new ChannelError(400, "Invalid search");
    return catalog(services, q);
  }));
  app.post("/api/channels/briefing", (req, reply) => run(reply, () => {
    const o = body(req.body, ["channelIds", "group", "question"]);
    if (o.channelIds !== undefined && (!Array.isArray(o.channelIds) || o.channelIds.length > 200 || !o.channelIds.every((x) => isId("channel", x)))) throw new ChannelError(400, "Invalid channels");
    const group = o.group === undefined ? undefined : text(o.group, 80, "group");
    const question = o.question === undefined ? undefined : text(o.question, 2000, "question");
    return briefing(services, { ...(o.channelIds ? { channelIds: o.channelIds as string[] } : {}), ...(group ? { group } : {}), ...(question ? { question } : {}) });
  }));
  app.post("/api/talk", (req, reply) => run(reply, async () => {
    const o = body(req.body, ["text", "medium", "documentId", "channelId"], ["text"]);
    const target = o.channelId === undefined || o.channelId === null ? null : channelId(typeof o.channelId === "string" ? o.channelId : undefined);
    return talkResponse(await talk(services, { ...parseTalk(o), channelId: target }));
  }));
  app.post<{ Params: P }>("/api/talk/:entryId/assign", (req, reply) => run(reply, async () => {
    const o = body(req.body, ["channelId"], ["channelId"]);
    if (!isId("entry", req.params.entryId)) throw new ChannelError(404, "Unknown entry");
    const target = channelId(typeof o.channelId === "string" ? o.channelId : undefined);
    const r = await assign(services, req.params.entryId, target);
    return { needsChannel: false, entry: r.entry, effect: r.effect, detail: detail(target) } satisfies TalkResponse;
  }));
  app.get<{ Querystring: { q?: string } }>("/api/history/search", (req, reply) => run(reply, () => {
    const q = req.query.q ?? "";
    if (typeof q !== "string" || q.length > 200) throw new ChannelError(400, "Invalid search");
    return { hits: searchHistory(services, q) };
  }));

  app.get<{ Params: P; Querystring: { all?: string } }>("/api/channels/:id", (req, reply) => run(reply, () => detail(channelId(req.params.id), flag(req.query.all))));
  app.patch<{ Params: P }>("/api/channels/:id", (req, reply) => run(reply, () => {
    const id = channelId(req.params.id);
    const o = body(req.body, ["name", "client", "kind", "purpose", "group", "pinned", "state"]);
    patchChannel(services, id, channelFields(o));
    return detail(id);
  }));
  app.get<{ Params: P }>("/api/channels/:id/pause-preview", (req, reply) => run(reply, () => pausePreview(services, channelId(req.params.id))));
  app.post<{ Params: P }>("/api/channels/:id/viewed", (req, reply) => run(reply, () => {
    body(req.body, []);
    const id = channelId(req.params.id);
    requireChannel(services.db, id);
    markViewed(services, id);
    return { ok: true as const };
  }));

  app.post<{ Params: P }>("/api/channels/:id/sources", (req, reply) => run(reply, () => {
    const id = channelId(req.params.id);
    const o = body(req.body, ["items"], ["items"]);
    addSources(services, id, parseSourceItems(o.items));
    return detail(id);
  }));
  app.patch<{ Params: P }>("/api/channels/:id/sources/:sourceId", (req, reply) => run(reply, () => {
    const id = channelId(req.params.id);
    const o = body(req.body, ["role", "roleNote", "label", "retry"]);
    patchSource(services, id, req.params.sourceId ?? "", {
      ...(o.role !== undefined ? { role: oneOf(o.role, SOURCE_ROLES, "role") } : {}), ...(o.roleNote !== undefined ? { roleNote: optText(o.roleNote, 1000, "roleNote") } : {}),
      ...(o.label !== undefined ? { label: text(o.label, 300, "label") } : {}), ...(o.retry !== undefined ? { retry: bool(o.retry, "retry") } : {}),
    });
    return detail(id);
  }));
  app.get<{ Params: P }>("/api/channels/:id/sources/:sourceId/impact", (req, reply) => run(reply, () => ({ claims: impact(services, channelId(req.params.id), req.params.sourceId ?? "") })));
  app.post<{ Params: P }>("/api/channels/:id/sources/:sourceId/remove", (req, reply) => run(reply, () => {
    body(req.body, []);
    const id = channelId(req.params.id);
    removeSource(services, id, req.params.sourceId ?? "");
    return detail(id);
  }));
  app.post<{ Params: P }>("/api/channels/:id/sources/:sourceId/move", (req, reply) => run(reply, () => {
    const id = channelId(req.params.id);
    const o = body(req.body, ["channelId"], ["channelId"]);
    moveSource(services, id, req.params.sourceId ?? "", channelId(typeof o.channelId === "string" ? o.channelId : undefined));
    return detail(id);
  }));
  app.post<{ Params: P }>("/api/channels/:id/review", (req, reply) => run(reply, async () => {
    body(req.body, []);
    const id = channelId(req.params.id);
    await review(services, id);
    return detail(id);
  }));
  app.post<{ Params: P }>("/api/channels/:id/talk", (req, reply) => run(reply, async () => {
    const id = channelId(req.params.id);
    const o = body(req.body, ["text", "medium", "documentId"], ["text"]);
    const r = await talkInChannel(services, id, parseTalk(o));
    return { needsChannel: false, entry: r.entry, effect: r.effect, detail: detail(id) } satisfies TalkResponse;
  }));
  app.post<{ Params: P }>("/api/channels/:id/ask", (req, reply) => run(reply, () => {
    const id = channelId(req.params.id);
    const o = body(req.body, ["question"], ["question"]);
    return ask(services, id, text(o.question, 2000, "question"));
  }));
  app.patch<{ Params: P }>("/api/channels/:id/facts/:factId", (req, reply) => run(reply, () => {
    const id = channelId(req.params.id);
    const o = body(req.body, ["text", "status", "statusReason", "party", "private", "dueAt"]);
    patchFact(services, id, req.params.factId ?? "", {
      ...(o.text !== undefined ? { text: text(o.text, 4000, "text") } : {}), ...(o.status !== undefined ? { status: oneOf(o.status, FACT_STATUSES, "status") } : {}),
      ...(o.statusReason !== undefined ? { statusReason: optText(o.statusReason, 1000, "statusReason") } : {}),
      ...(o.party !== undefined ? { party: o.party === null ? null : oneOf(o.party, PARTIES, "party") } : {}),
      ...(o.private !== undefined ? { private: bool(o.private, "private") } : {}), ...(o.dueAt !== undefined ? { dueAt: optDate(o.dueAt, "dueAt") } : {}),
    });
    return detail(id);
  }));
  app.post<{ Params: P }>("/api/channels/:id/changes/:changeId/undo", (req, reply) => run(reply, () => {
    body(req.body, []);
    const id = channelId(req.params.id);
    undo(services, id, req.params.changeId ?? "");
    return detail(id);
  }));
  app.post<{ Params: P }>("/api/channels/:id/phases", (req, reply) => run(reply, () => {
    const id = channelId(req.params.id);
    const o = body(req.body, ["name", "stage", "status"], ["name", "stage"]);
    addPhase(services, id, { name: text(o.name, 120, "name"), stage: oneOf(o.stage, STAGES, "stage"), ...(o.status !== undefined ? { status: oneOf(o.status, PHASE_STATUSES, "status") } : {}) });
    return detail(id);
  }));
  app.patch<{ Params: P }>("/api/channels/:id/phases/:phaseId", (req, reply) => run(reply, () => {
    const id = channelId(req.params.id);
    const o = body(req.body, ["name", "stage", "status", "position"]);
    if (o.position !== undefined && (!Number.isInteger(o.position) || (o.position as number) < 0 || (o.position as number) > 1000)) throw new ChannelError(400, "Invalid position");
    patchPhase(services, id, req.params.phaseId ?? "", {
      ...(o.name !== undefined ? { name: text(o.name, 120, "name") } : {}), ...(o.stage !== undefined ? { stage: oneOf(o.stage, STAGES, "stage") } : {}),
      ...(o.status !== undefined ? { status: oneOf(o.status, PHASE_STATUSES, "status") } : {}), ...(o.position !== undefined ? { position: o.position as number } : {}),
    });
    return detail(id);
  }));
  app.post<{ Params: P }>("/api/channels/:id/reminders", (req, reply) => run(reply, () => {
    const id = channelId(req.params.id);
    const o = body(req.body, ["kind", "text", "factId", "dueAt", "untilText", "unlessText"], ["kind", "text"]);
    if (o.factId !== undefined && o.factId !== null && !isId("fact", o.factId)) throw new ChannelError(400, "Invalid factId");
    addReminder(services, id, {
      kind: oneOf(o.kind, ["remind", "quiet"] as const, "kind"), text: text(o.text, 1000, "text"), factId: (o.factId as string | null | undefined) ?? null,
      dueAt: optDate(o.dueAt, "dueAt"), untilText: optText(o.untilText, 300, "untilText"), unlessText: optText(o.unlessText, 300, "unlessText"),
    });
    return detail(id);
  }));
  app.patch<{ Params: P }>("/api/channels/:id/reminders/:reminderId", (req, reply) => run(reply, () => {
    const id = channelId(req.params.id);
    const o = body(req.body, ["state"], ["state"]);
    patchReminder(services, id, req.params.reminderId ?? "", oneOf(o.state, ["active", "acknowledged", "done", "cancelled"] as const, "state"));
    return detail(id);
  }));
  app.get<{ Params: P }>("/api/channels/:id/legacy", (req, reply) => run(reply, () => legacyPreview(services, channelId(req.params.id))));
  app.post<{ Params: P }>("/api/channels/:id/legacy/import", (req, reply) => run(reply, () => {
    const id = channelId(req.params.id);
    const o = body(req.body, ["keys"], ["keys"]);
    if (!Array.isArray(o.keys) || o.keys.length < 1 || o.keys.length > 500 || !o.keys.every((k) => typeof k === "string" && k.length <= 200)) throw new ChannelError(400, "Invalid keys");
    importLegacy(services, id, o.keys as string[]);
    return detail(id);
  }));
}
