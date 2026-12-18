/**
 * Voice tools: JSON-schema definitions for the Realtime model and the server-side executor, built around channels.
 * Writes are two-step and enforced here: the first call prepares and stores the exact action under a single-use
 * token; only a confirmed second call (or a click on the confirm card) runs it. Every model-facing string goes
 * through speakable(). Meeting quotes and transcripts are never read. Private notes and commercial details are only
 * spoken when the owner names that channel; portfolio-wide answers leave them out.
 */
import type { DocumentService } from "../documents/types.ts";
import { ask } from "../channels/ask.ts";
import { briefing } from "../channels/briefing.ts";
import type { ChannelServices } from "../channels/services.ts";
import { ChannelError, getChannel, listChannels } from "../channels/store.ts";
import { namedChannels, talkInChannel, undoLastEntry } from "../channels/talk.ts";
import type { Channel } from "../channels/types.ts";
import { understanding } from "../channels/understanding.ts";
import { channelLink, homeLink, libraryLink, settingsLink } from "../ui/navigation.ts";
import type { ActionCard, CardTone, ConfirmClickRequest, DataScope, DocumentMeta, ToolCallRequest, ToolCallResponse, UiDirective } from "./types.ts";
import { LIMITS } from "./types.ts";
import type { ToolDefinition } from "./session-config.ts";
import type { ConfirmStore } from "./confirm.ts";
import type { ActionStatus, VoiceStore } from "./store.ts";
import { resolveNamed } from "./resolve.ts";
import { speakable } from "./safety.ts";

// ---- definitions -------------------------------------------------------------------------------------------

type Props = Record<string, Record<string, unknown>>;
const str = (description: string, extra: Record<string, unknown> = {}) => ({ type: "string", description, ...extra });
const CHANNEL = str("Channel name (or client) as the user said it, or its id from an earlier result. Optional when the user is looking at a channel.");

function def(name: string, description: string, props: Props = {}, required: string[] = []): ToolDefinition {
  return { name, description, parameters: { type: "object", properties: props, required, additionalProperties: false } };
}
const CONFIRM_PROPS: Props = {
  confirmToken: str("Only on the second call: the confirmToken from the prepared result."),
  userConfirmed: { type: "boolean", description: "Only on the second call: true when the user said yes, false when they said no." },
};
function write(name: string, description: string, props: Props): ToolDefinition {
  // No property is schema-required: the confirm call sends only the token.
  return def(name, `${description} Two steps: the first call prepares and returns a "say" line to read once and ask "Okay?". Then call again with only confirmToken and userConfirmed.`, { ...props, ...CONFIRM_PROPS }, []);
}

export const READ_TOOL_DEFS: readonly ToolDefinition[] = [
  def("list_channels", "The user's channels in their own order (pinned first): name, phase, whether anything needs them, whether DAVE could check the sources. Never ranked by DAVE."),
  def("catch_up", "The 20-second catch-up on one channel: objective, acceptance position, the most important gap and who acts next.", { channel: CHANNEL }),
  def("ask_channel", "Answer a question about one channel from DAVE's recorded understanding (what can wait, what did I tell you that isn't in the contract, can we call Phase 1 done...). Never changes anything; hypotheticals included.", { channel: CHANNEL, question: str("The user's question in their words.") }, ["question"]),
  def("why", "Show what a conclusion about one channel rests on: the evidence, its sources and the uncertainties.", { channel: CHANNEL, topic: str("What the user wants explained.") }, ["topic"]),
  def("briefing", "A briefing across channels the user names (or one group), with why each qualifies, in the user's own order. Read-only.", {
    channels: { type: "array", items: { type: "string" }, maxItems: 20, description: "Channel names. Omit for the whole portfolio." }, group: str("A group name."), question: str("What the briefing is for, e.g. 'client work with an acceptance decision this week'."),
  }),
  def("list_documents", "Files the user shared with DAVE."),
  def("read_document", "Read a window of a shared document's text. Use page for PDFs or offset to continue.", { document: str("Document name or id."), page: { type: "integer", minimum: 1 }, offset: { type: "integer", minimum: 0 } }, ["document"]),
  def("voice_history", "Summaries of recent voice sessions."),
];

export const WRITE_TOOL_DEFS: readonly ToolDefinition[] = [
  write("tell_channel", "Give one channel an update in the user's own words (a correction, new direction, a date, who owns what, 'don't raise it until...'). DAVE interprets it and says what changed. Questions and hypotheticals are not updates: use ask_channel.", { channel: CHANNEL, text: str("What the user said, close to their words.") }),
  write("undo_last_update", "Undo the user's latest update to a channel (everything it changed).", { channel: CHANNEL }),
];

export const IMMEDIATE_TOOL_DEFS: readonly ToolDefinition[] = [
  def("open_page", "Show a page of the DAVE app: home (the portfolio), channel (one channel), library (history search, meetings, Ask) or settings.", { page: { type: "string", enum: ["home", "channel", "library", "settings"] }, channel: CHANNEL }, ["page"]),
  def("end_session", "End the voice session when the user is done."),
  def("approve_session", "Turn Approve all for this session on (only when the user themselves just said so, for example 'you have my approval') or off ('ask me again'). While on, write tools apply without asking.", { on: { type: "boolean" } }, ["on"]),
];

export const VOICE_TOOLS: readonly ToolDefinition[] = [...READ_TOOL_DEFS, ...WRITE_TOOL_DEFS, ...IMMEDIATE_TOOL_DEFS];
export const VOICE_TOOL_NAMES: ReadonlySet<string> = new Set(VOICE_TOOLS.map((t) => t.name));
const WRITE_NAMES: ReadonlySet<string> = new Set(WRITE_TOOL_DEFS.map((t) => t.name));
/** Channel screens reload with the portfolio scope. */
const CHANNEL_SCOPES: DataScope[] = ["portfolio"];

// ---- executor ----------------------------------------------------------------------------------------------

export type ToolDeps = {
  channels: ChannelServices;
  documents: DocumentService;
  store: VoiceStore;
  confirms: ConfirmStore<PreparedAction>;
  now: () => Date;
};

type Done = { response: ToolCallResponse; status: ActionStatus; summary: string };
export type PreparedAction = { run: () => Promise<Done> | Done };
type Prepared = { confirm: { title: string; say: string; details: string[]; run: () => Promise<Done> | Done } };
type Result = Done | Prepared;
/** channelId: the channel the user is looking at (page context), used when they don't name one. */
export type Ctx = { sessionId: string; channelId: string | null; autoApprove: boolean };
type Args = Record<string, unknown>;

/** A user-facing refusal (bad args, ambiguity). Caught inside the executor; never escapes. */
class Refusal extends Error {
  readonly output: Record<string, unknown>;
  constructor(say: string, output: Record<string, unknown> = {}) { super(say); this.output = output; }
}

const sp = (t: string | null | undefined, max = 300): string => speakable(t ?? "", max);
const card = (tone: CardTone, title: string, detail?: string, link?: string): ActionCard => ({ tone, title: sp(title, 120), ...(detail ? { detail: sp(detail, 240) } : {}), ...(link ? { link } : {}) });
const json = (o: unknown): string => JSON.stringify(o);

function read(output: Record<string, unknown>, title: string, tone: CardTone = "gray", ui?: UiDirective): Done {
  return { response: { ok: true, output: json(output), card: card(tone, title), ...(ui ? { ui } : {}) }, status: "done", summary: `Read: ${title}` };
}
function done(say: string, scopes: DataScope[], title: string, extra: Partial<ToolCallResponse> = {}): Done {
  const s = sp(say);
  return { response: { ok: true, output: json({ done: true, say: s }), card: card("green", title, s), ui: { refresh: scopes }, ...extra }, status: "done", summary: s };
}
function failure(message: string, status: ActionStatus, extra: Record<string, unknown> = {}): Done {
  const m = sp(message);
  return { response: { ok: false, output: json({ error: m, ...extra }), error: m, card: card("red", status === "refused" ? "DAVE couldn't do that" : "That didn't work", m) }, status, summary: `Failed: ${m}` };
}

function text(a: Args, key: string, max: number, required: true): string;
function text(a: Args, key: string, max: number, required?: false): string | undefined;
function text(a: Args, key: string, max: number, required = false): string | undefined {
  const v = a[key];
  if (v === undefined || v === null || (typeof v === "string" && !v.trim())) { if (required) throw new Refusal(`I need the ${key} for that.`); return undefined; }
  if (typeof v !== "string") throw new Refusal(`The ${key} should be words.`);
  if (v.length > max) throw new Refusal(`The ${key} is too long.`);
  return v.trim();
}
function oneOf<T extends string>(a: Args, key: string, allowed: readonly T[]): T {
  const hit = allowed.find((x) => x === a[key]);
  if (!hit) throw new Refusal(`The ${key} must be one of: ${allowed.join(", ")}.`);
  return hit;
}
const join = (xs: string[]): string => xs.length <= 1 ? (xs[0] ?? "") : `${xs.slice(0, -1).join(", ")} or ${xs[xs.length - 1]}`;

export function createToolExecutor(deps: ToolDeps) {
  const services = deps.channels;
  const named = (c: Channel) => [{ id: c.id, name: c.name }, ...(c.client && c.client !== c.name ? [{ id: c.id, name: c.client }] : [])];

  /**
   * The channel the user means. `explicit` is true when they named it: only then may private notes be spoken.
   * Without a name, the page's channel is used; otherwise DAVE asks (never guesses from activity).
   */
  function channelOf(a: Args, ctx: Ctx, required = true): { channel: Channel; explicit: boolean } | null {
    const q = text(a, "channel", 200);
    const all = listChannels(services.db);
    if (!q) {
      const here = ctx.channelId ? getChannel(services.db, ctx.channelId) : null;
      if (here && here.state !== "archived") return { channel: here, explicit: false };
      if (required) throw new Refusal("Which channel do you mean?", { needsChannel: true, candidates: all.slice(0, 6).map((c) => sp(c.name, 60)) });
      return null;
    }
    const r = resolveNamed(q, all.flatMap(named));
    if ("project" in r) { const c = all.find((x) => x.id === r.project.id); if (c) return { channel: c, explicit: true }; }
    if ("ambiguous" in r) throw new Refusal(`Which one: ${join([...new Set(r.candidates)].map((c) => sp(c, 60)))}?`, { ambiguous: true, candidates: r.candidates.map((c) => sp(c, 60)) });
    throw new Refusal(`I couldn't find a channel called ${sp(q, 60)}.`, { notFound: true });
  }
  function documentOf(q: string): DocumentMeta {
    const r = resolveNamed(q, deps.documents.list({ limit: 200 }));
    if ("project" in r) return r.project;
    if ("ambiguous" in r) throw new Refusal(`Which document: ${join(r.candidates.map((c) => sp(c, 80)))}?`, { ambiguous: true, candidates: r.candidates.map((c) => sp(c, 80)) });
    throw new Refusal("I couldn't find that document.", { notFound: true });
  }
  const docOut = (d: DocumentMeta) => ({ documentId: d.id, name: sp(d.name, 120), kind: d.kind, pages: d.pages, textState: d.textState });
  const confirm = (title: string, say: string, details: string[], run: () => Promise<Done> | Done): Prepared => ({ confirm: { title: sp(title, 120), say: sp(say), details: details.map((d) => sp(d, 200)).slice(0, 8), run } });
  const lines = (xs: { text: string }[], n: number, max = 200) => xs.slice(0, n).map((l) => sp(l.text, max));

  const handlers: Record<string, (a: Args, ctx: Ctx) => Promise<Result> | Result> = {
    approve_session: () => failure("Approve all is handled by the voice session.", "refused"),
    list_channels: () => {
      const channels = listChannels(services.db).map((c) => {
        const u = understanding(services, c, { persist: false, includePrivate: false });
        const ph = u.phases[0]?.phase ?? null;
        return { channelId: c.id, name: sp(c.name, 60), client: c.client ? sp(c.client, 60) : null, state: c.state, group: c.group ? sp(c.group, 40) : null, phase: ph ? sp(ph.name, 60) : null,
          needsMe: u.needsMe[0] ? sp(u.needsMe[0].text, 160) : null, quiet: u.quiet, checked: u.coverage.selected > 0 && u.coverage.readable > 0 };
      });
      return read({ channels, note: channels.length ? "This is the user's own order." : "No channels yet. Offer to open home to create the first one." }, "Your channels");
    },
    catch_up: (a, ctx) => {
      const ch = channelOf(a, ctx);
      const c = ch?.channel as Channel;
      const u = understanding(services, c, { persist: false, includePrivate: ch?.explicit ?? false });
      return read({ channel: sp(c.name, 60), short: sp(u.headline, 600), needsMe: lines(u.needsMe, 3), waitingOn: lines(u.waitingOn, 3), provisional: u.provisional,
        privateLeftOut: !ch?.explicit, nothingNeeded: u.needsMe.length === 0 ? "No action needed from you right now." : null }, `Catch-up: ${c.name}`, "blue", { navigate: channelLink(c.id) });
    },
    ask_channel: async (a, ctx) => {
      const question = text(a, "question", 1000, true);
      const ch = channelOf(a, ctx);
      const c = ch?.channel as Channel;
      const r = await ask(services, c.id, question, { includePrivate: ch?.explicit ?? false });
      return read({ channel: sp(c.name, 60), short: sp(r.short, 600), detail: r.detail ? sp(r.detail, 900) : null, uncertainties: r.uncertainties.slice(0, 3).map((u) => sp(u, 200)), nothingChanged: true }, `Asked about ${c.name}`);
    },
    why: async (a, ctx) => {
      const topic = text(a, "topic", 500, true);
      const ch = channelOf(a, ctx);
      const c = ch?.channel as Channel;
      const r = await ask(services, c.id, `Why do you think ${topic}? Show me the evidence.`, { includePrivate: ch?.explicit ?? false });
      // Source labels and locators only: never quotes or transcripts.
      return read({ channel: sp(c.name, 60), short: sp(r.short, 600), detail: r.detail ? sp(r.detail, 900) : null, sources: r.refs.slice(0, 6).map((x) => sp(`${x.label}${x.locator ? `, ${x.locator}` : ""}`, 120)),
        uncertainties: r.uncertainties.slice(0, 3).map((u) => sp(u, 200)) }, `Why: ${c.name}`);
    },
    briefing: async (a) => {
      const names = a.channels;
      if (names !== undefined && (!Array.isArray(names) || names.length > 20 || !names.every((n) => typeof n === "string" && n.length <= 200))) throw new Refusal("Name the channels as a short list.");
      const all = listChannels(services.db);
      const ids = (names as string[] | undefined)?.map((n) => {
        const r = resolveNamed(n, all.flatMap(named));
        if ("project" in r) return r.project.id;
        throw new Refusal("ambiguous" in r ? `Which one: ${join(r.candidates.map((c) => sp(c, 60)))}?` : `I couldn't find a channel called ${sp(n, 60)}.`);
      });
      const group = text(a, "group", 80), question = text(a, "question", 1000);
      const b = await briefing(services, { ...(ids ? { channelIds: [...new Set(ids)] } : {}), ...(group ? { group } : {}), ...(question ? { question } : {}) });
      return read({ entries: b.entries.map((e) => ({ channel: sp(e.name, 60), qualifies: e.qualifies, why: sp(e.why, 200), summary: e.qualifies ? sp(e.summary, 400) : null })), note: "In the user's own order. Private notes are left out." }, "Briefing", "blue");
    },
    list_documents: () => read({ documents: deps.documents.list({ limit: 20 }).map(docOut) }, "Shared documents"),
    read_document: (a) => {
      const d = documentOf(text(a, "document", 300, true));
      const page = a.page === undefined ? undefined : Number.isSafeInteger(a.page) && Number(a.page) >= 1 ? Number(a.page) : null;
      const offset = a.offset === undefined ? undefined : Number.isSafeInteger(a.offset) && Number(a.offset) >= 0 ? Number(a.offset) : null;
      if (page === null || offset === null) throw new Refusal("The page or offset is not valid.");
      const r = deps.documents.read(d.id, { ...(page !== undefined ? { page } : {}), ...(offset !== undefined ? { offset } : {}), maxChars: LIMITS.readWindowChars });
      if (!r) return failure(d.textState === "pending" ? "That document is still being read. Try again in a moment." : "DAVE has no text for that document.", "refused");
      return read({ ...docOut(r.document), page: r.page, pages: r.pages, offset: r.offset, nextOffset: r.nextOffset, text: sp(r.text, LIMITS.readWindowChars) }, `Read ${r.document.name}`, "gray", { refresh: [] });
    },
    voice_history: () => read({ sessions: deps.store.history(5).map((h) => ({ date: h.startedAt.slice(0, 10), channel: h.projectName ? sp(h.projectName, 60) : null, summary: h.summary ? sp(h.summary, 300) : null })) }, "Recent voice sessions"),

    // ---- writes (confirm-gated)
    tell_channel: (a, ctx) => {
      const words = text(a, "text", 4000, true);
      let ch = channelOf(a, ctx, false);
      if (!ch) {
        // Only an unambiguous name in the words themselves picks the channel; otherwise ask.
        const hits = namedChannels(services, words).filter((h) => h.channel.state !== "archived");
        if (hits.length !== 1 || !hits[0]) throw new Refusal("Which channel is that about?", { needsChannel: true, candidates: (hits.length ? hits.map((h) => h.channel) : listChannels(services.db)).slice(0, 6).map((c) => sp(c.name, 60)) });
        ch = { channel: hits[0].channel, explicit: true };
      }
      const c = ch.channel;
      return confirm(`Update ${c.name}`, `Tell ${c.name}: ${words}`, [], async () => {
        const r = await talkInChannel(services, c.id, { text: words, medium: "voice", documentId: null });
        const e = r.effect;
        const say = `${e.reply}${e.question ? ` ${e.question}` : ""}`;
        return done(say, CHANNEL_SCOPES, e.interpreted ? `Updated ${c.name}` : `Saved to ${c.name}`, { card: card(e.conflicts.length ? "amber" : "green", `${c.name}: ${e.changed.length ? `${e.changed.length} change${e.changed.length === 1 ? "" : "s"}` : "no change"}`, say, channelLink(c.id)) });
      });
    },
    undo_last_update: (a, ctx) => {
      const c = channelOf(a, ctx)?.channel as Channel;
      const last = services.db.prepare("SELECT text FROM channel_entries WHERE channel_id = ? AND state IN ('applied','saved') ORDER BY created_at DESC, rowid DESC LIMIT 1").get(c.id) as { text: string } | undefined;
      if (!last) throw new Refusal(`There is no update to undo in ${sp(c.name, 60)}.`);
      return confirm(`Undo in ${c.name}`, `Undo your last update to ${c.name}: ${last.text}`, [], () => {
        const e = undoLastEntry(services, c.id);
        if (!e) return failure("That update is already gone.", "failed");
        return done(`Undone in ${c.name}. Everything that update changed is back as it was.`, CHANNEL_SCOPES, "Update undone");
      });
    },

    // ---- immediate
    open_page: (a, ctx) => {
      const page = oneOf(a, "page", ["home", "channel", "library", "settings"] as const);
      const c = page === "channel" ? channelOf(a, ctx)?.channel ?? null : null;
      const link = page === "home" ? homeLink() : page === "channel" && c ? channelLink(c.id) : page === "library" ? libraryLink() : settingsLink();
      const label = c ? c.name : page;
      return { response: { ok: true, output: json({ done: true, say: sp(`Showing ${label}.`) }), card: card("gray", `Opened ${label}`, undefined, link), ui: { navigate: link } }, status: "done", summary: `Read: opened ${label}` };
    },
    end_session: () => ({ response: { ok: true, output: json({ done: true, say: "Goodbye." }), endSession: true, card: card("gray", "Session ended") }, status: "done", summary: "Read: ended the session" }),
  };

  async function guarded(fn: () => Promise<Result> | Result): Promise<Result> {
    try { return await fn(); }
    catch (e) {
      if (e instanceof Refusal) return failure(e.message, "refused", e.output);
      if (e instanceof ChannelError) return failure(e.message, e.status === 503 ? "failed" : "refused");
      const status = (e as { statusCode?: unknown } | null)?.statusCode;
      if (typeof status === "number" && status < 500 && e instanceof Error) return failure(e.message, "refused");
      return failure("Something went wrong inside DAVE. Nothing was changed.", "failed");
    }
  }
  async function runStored(fn: () => Promise<Done> | Done): Promise<Done> {
    const r = await guarded(fn);
    if ("confirm" in r) return failure("Something went wrong inside DAVE.", "failed");
    return r.status === "done" ? { ...r, status: "confirmed" } : r;
  }

  async function execute(ctx: Ctx, req: ToolCallRequest): Promise<ToolCallResponse> {
    const prior = deps.store.getAction(ctx.sessionId, req.callId);
    if (prior) return prior;
    let result: Done;
    const handler = handlers[req.name];
    if (!handler || !VOICE_TOOL_NAMES.has(req.name)) result = failure("DAVE has no tool by that name.", "refused");
    else if (WRITE_NAMES.has(req.name) && req.args.confirmToken !== undefined) {
      const token = req.args.confirmToken;
      const yes = req.args.userConfirmed;
      if (typeof token !== "string" || typeof yes !== "boolean") result = failure("Send the confirmToken with userConfirmed true or false.", "refused");
      else {
        const taken = deps.confirms.take(ctx.sessionId, token, req.name);
        if (!taken.ok) result = failure(taken.reason === "expired" ? "That confirmation expired. Prepare the change again and ask once more." : "That confirmation is not valid any more. Prepare the change again.", "refused");
        else if (!yes) result = { response: { ok: true, output: json({ cancelled: true, say: "Okay, nothing changed." }), card: card("gray", "Cancelled", taken.card.title) }, status: "cancelled", summary: `Cancelled: ${taken.card.title}` };
        else result = await runStored(taken.action.run);
      }
    } else {
      const r = await guarded(() => handler(req.args, ctx));
      if ("confirm" in r && ctx.autoApprove) {
        const ran = await runStored(r.confirm.run);
        if (ran.status !== "confirmed") result = ran;
        else {
          const say = sp(ran.summary);
          result = {
            response: { ...ran.response, output: json({ done: true, autoApproved: true, say }), card: card("green", r.confirm.title, `Approved for this session. ${say}`) },
            status: "confirmed", summary: `Approved for this session: ${ran.summary}`,
          };
        }
      } else if ("confirm" in r) {
        const c = deps.confirms.prepare(ctx.sessionId, req.name, { run: r.confirm.run }, r.confirm.say, r.confirm.title, r.confirm.details);
        result = { response: { ok: true, output: json({ needsConfirmation: true, confirmToken: c.token, say: c.say }), confirm: c, card: card("amber", c.title, c.say) }, status: "needs_confirmation", summary: `Asked: ${c.title}` };
      } else result = r;
    }
    deps.store.putAction(ctx.sessionId, req.callId, req.name, result.status, result.summary, result.response);
    return result.response;
  }

  /** The amber card's Confirm / Not that buttons. */
  async function click(sessionId: string, req: ConfirmClickRequest): Promise<ToolCallResponse> {
    const taken = deps.confirms.take(sessionId, req.token);
    let result: Done;
    if (!taken.ok) result = failure(taken.reason === "expired" ? "That confirmation expired." : "That confirmation is not valid any more.", "refused");
    else if (!req.accept) result = { response: { ok: true, output: json({ cancelled: true, say: "The user clicked Not that. Nothing changed." }), card: card("gray", "Cancelled", taken.card.title) }, status: "cancelled", summary: `Cancelled: ${taken.card.title}` };
    else result = await runStored(taken.action.run);
    deps.store.putAction(sessionId, `click:${req.token.slice(0, 64)}`, taken.ok ? taken.toolName : "confirm", result.status, result.summary, result.response);
    return result.response;
  }

  return { execute, click };
}
export type ToolExecutor = ReturnType<typeof createToolExecutor>;
