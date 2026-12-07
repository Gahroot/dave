/**
 * Objective proposals for the operator's authorization step (`dave.objective-proposal/v1`). Read-only: DAVE describes
 * what needs to happen; Pew asks the operator; EZ Coder Play executes. Nothing here starts, queues or sends anything.
 *
 * Routes (loopback origin/CSRF guard like every /api/intel route):
 *  GET /api/intel/proposals       -> ObjectiveProposalList
 *  GET /api/intel/proposals/:id   -> ObjectiveProposal (404 when unknown)
 *
 * Privacy: titles, outcomes, criteria and context are paraphrases DAVE already holds, passed through `sanitize`:
 * secrets redacted, links and e-mail addresses removed, and any verbatim meeting quote cut out. Source references carry
 * labels and ids only, never quote text. Transcripts are never read here.
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { Db } from "../db/index.ts";
import { meetingStore } from "../meetings/store.ts";
import type { MeetingItem } from "../meetings/types.ts";
import { redactSecrets } from "../voice/safety.ts";
import { hash } from "./store.ts";
import type { IntelItem, Objective, ObjectiveCategory } from "./types.ts";
import type { IntelService } from "./service.ts";

export const PROPOSAL_SCHEMA = "dave.objective-proposal/v1";
export const PROPOSAL_LIST_SCHEMA = "dave.objective-proposal-list/v1";

export type NonExecutableReason = "tentative" | "human_only" | "blocked" | "closed" | "no_target";
export type ProposalTarget = { path: string; name: string; daveProjectId: string; role: "primary" | "related" };
export type ProposalConstraints = {
  noDeploy: true; noMerge: true; noPush: true; noDependencyChanges: true; noExternalComms: true; noCredentialChanges: true; extra: string[];
};
export type ObjectiveProposal = {
  schema: typeof PROPOSAL_SCHEMA;
  proposalId: string;
  revision: string;
  idempotencyKey: string;
  title: string;
  outcome: string;
  basis: "confirmed" | "inferred";
  executable: boolean;
  nonExecutableReason?: NonExecutableReason;
  targets: ProposalTarget[];
  definitionOfDone: string[];
  acceptanceCriteria: { id: string; text: string }[];
  context: string;
  dependencies: string[];
  uncertainties: string[];
  humanOnly: string[];
  constraints: ProposalConstraints;
  sourceRefs: { kind: string; id: string; label: string; observedAt?: string }[];
  targetItemIds: string[];
  updatedAt: string;
};
export type ObjectiveProposalList = { schema: typeof PROPOSAL_LIST_SCHEMA; generatedAt: string; proposals: ObjectiveProposal[] };

const ID = /^[a-f0-9]{16}$/;
const CATEGORIES: readonly ObjectiveCategory[] = ["coding", "investigation", "client_action", "access_configuration", "testing", "deployment", "training", "approval"];
const CONSTRAINT_EXTRA = [
  "Stay within the listed target projects; ask before touching any other project",
  "Report changed files, commits, checks run and each acceptance criterion's result so a person can verify it",
];
/** Definition-of-done lines only a person can satisfy: they become humanOnly steps, never coder criteria. */
const HUMAN_DOD = /(marked (done|resolved|verified)|in DAVE\b|client has acknowledged|acknowledged it|delivered to the client|client or third party|has been received|recorded in DAVE)/i;

const URL = /\b(?:https?|ftp|file|wss?):\/\/[^\s<>"')]+/gi;
const WWW = /\bwww\.[a-z0-9-]+(?:\.[a-z0-9-]+)+[^\s<>"')]*/gi;
const EMAIL = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;

const norm = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/**
 * Case folding exactly as a non-unicode `i` RegExp compares UTF-16 code units (ECMA-262 Canonicalize): the single
 * upper-case code unit, unless upper-casing yields several units or maps a non-ASCII unit to ASCII. A literal `gi`
 * pattern matches a text exactly where its folded form occurs in the folded text, so the folded strings tell, without
 * running any RegExp, which quote patterns can match.
 */
let FOLD: Uint16Array | null = null;
function fold(s: string): string {
  if (!FOLD) {
    FOLD = new Uint16Array(65536);
    for (let c = 0; c < 65536; c++) {
      const u = String.fromCharCode(c).toUpperCase();
      FOLD[c] = u.length !== 1 || (c >= 128 && u.charCodeAt(0) < 128) ? c : u.charCodeAt(0);
    }
  }
  const table = FOLD;
  let out = "";
  for (let i = 0; i < s.length; i += 4096) {
    const chunk = new Uint16Array(Math.min(4096, s.length - i));
    for (let j = 0; j < chunk.length; j++) chunk[j] = table[s.charCodeAt(i + j)] ?? 0;
    out += String.fromCharCode(...chunk);
  }
  return out;
}

/** Every quote pattern sanitize() removes, in the order it removes them, indexed by the first KEY folded characters. */
type QuoteMatcher = { patterns: { re: RegExp; folded: string }[]; byKey: Map<string, number[]> };
const KEY = 12; // no pattern is shorter: whole quotes are at least 12 characters, 8-word runs at least 15
const EMPTY_MATCHER: QuoteMatcher = { patterns: [], byKey: new Map() };
const matchers = new WeakMap<readonly string[], { length: number; matcher: QuoteMatcher }>();
const literal = (s: string): RegExp => new RegExp(s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi");

function quoteMatcher(quotes: readonly string[]): QuoteMatcher {
  if (!quotes.length) return EMPTY_MATCHER;
  const hit = matchers.get(quotes);
  if (hit && hit.length === quotes.length) return hit.matcher;
  const patterns: QuoteMatcher["patterns"] = [];
  for (const q of quotes) {
    const n = q.trim();
    if (n.length < 12) continue;
    // Literal (case-insensitive) match of the whole quote, and of any 8-word run from it.
    const texts = [n];
    const words = n.split(/\s+/);
    for (let i = 0; i + 8 <= words.length; i++) texts.push(words.slice(i, i + 8).join(" "));
    for (const t of texts) patterns.push({ re: literal(t), folded: fold(t) });
  }
  const byKey = new Map<string, number[]>();
  patterns.forEach((p, i) => {
    const k = p.folded.slice(0, KEY);
    const list = byKey.get(k);
    if (list) list.push(i); else byKey.set(k, [i]);
  });
  const matcher = { patterns, byKey };
  matchers.set(quotes, { length: quotes.length, matcher });
  return matcher;
}

/** The patterns (index > after) whose folded text occurs in the folded text, ascending. */
function candidates(m: QuoteMatcher, folded: string, after: number): number[] {
  const found = new Set<number>();
  for (let i = 0; i + KEY <= folded.length; i++) {
    const list = m.byKey.get(folded.slice(i, i + KEY));
    if (list) for (const p of list) if (p > after && !found.has(p) && folded.includes(m.patterns[p]!.folded)) found.add(p);
  }
  return [...found].sort((a, b) => a - b);
}

/**
 * Applies every quote pattern in order, each to the text the previous ones left (identical to running all of them),
 * but runs only the patterns that occur, re-checking after each actual removal.
 */
function removeQuotes(text: string, m: QuoteMatcher): string {
  if (!m.patterns.length || text.length < KEY) return text;
  let out = text;
  let pending = candidates(m, fold(out), -1);
  while (pending.length) {
    const p = pending[0]!;
    const next = out.split(m.patterns[p]!.re).join("[quote removed]");
    if (next === out) { pending = pending.slice(1); continue; }
    out = next;
    pending = candidates(m, fold(out), p);
  }
  return out;
}

/**
 * Integration-safe text: secrets redacted, links and e-mail addresses removed, any known verbatim meeting quote (or an
 * eight-word run of one) cut out, single-spaced and clipped. `quotes` are the private quotes this text must never carry.
 */
export function sanitize(text: string, max: number, quotes: readonly string[] = [], keepLines = false): string {
  let out = redactSecrets(text).replace(URL, "[link removed]").replace(WWW, "[link removed]").replace(EMAIL, "[email removed]");
  out = removeQuotes(out, quoteMatcher(quotes));
  out = keepLines ? out.split("\n").map((l) => l.replace(/[ \t]+/g, " ").trimEnd()).join("\n").trim() : out.replace(/\s+/g, " ").trim();
  return out.length <= max ? out : `${out.slice(0, Math.max(0, max - 1)).trimEnd()}…`;
}

/** Canonical JSON: object keys sorted, arrays in order. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    const o = value as Record<string, unknown>;
    return `{${Object.keys(o).filter((k) => o[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

/** 16-hex sha256 of the proposal's executable content (contract §0). Any change there is a new revision. */
export function proposalRevision(p: Pick<ObjectiveProposal, "title" | "outcome" | "definitionOfDone" | "acceptanceCriteria" | "targets" | "constraints" | "humanOnly" | "context">): string {
  const content = { title: p.title, outcome: p.outcome, definitionOfDone: p.definitionOfDone, acceptanceCriteria: p.acceptanceCriteria, targets: p.targets,
    constraints: p.constraints, humanOnly: p.humanOnly, context: p.context };
  return createHash("sha256").update(canonicalJson(content)).digest("hex").slice(0, 16);
}

type Project = { id: string; name: string; path: string; hidden: boolean; exists: boolean };

/**
 * The shared project key (contract §0): the absolute realpath as the file system spells it. DAVE's own
 * `canonical_path` is lower-cased on case-insensitive systems, so it is re-resolved here; a missing path keeps it.
 */
export function projectKey(p: string): string {
  try { return fs.realpathSync.native(p); } catch { return p; }
}
export type ProposalSource = Pick<IntelService, "objectives" | "portfolioProjects" | "projectIntel" | "store">;

const constraints = (): ProposalConstraints => ({ noDeploy: true, noMerge: true, noPush: true, noDependencyChanges: true, noExternalComms: true, noCredentialChanges: true, extra: [...CONSTRAINT_EXTRA] });
const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Other projects named in the work's own words (names or folder names, whole words, at least 4 characters). */
function relatedProjects(primary: Project, projects: Project[], texts: string[]): Project[] {
  const hay = texts.join("\n");
  return projects.filter((p) => p.id !== primary.id && !p.hidden && p.exists && p.path).filter((p) => {
    const keys = [...new Set([p.name, path.basename(p.path)].map((k) => k.trim()).filter((k) => k.length >= 4))];
    return keys.some((k) => new RegExp(`(^|[^A-Za-z0-9_-])${escape(k)}($|[^A-Za-z0-9_-])`, "i").test(hay));
  }).sort((a, b) => a.path.localeCompare(b.path));
}

function finish(base: Omit<ObjectiveProposal, "schema" | "revision" | "idempotencyKey">): ObjectiveProposal {
  const revision = proposalRevision(base);
  const out: ObjectiveProposal = { schema: PROPOSAL_SCHEMA, ...base, revision, idempotencyKey: `dave:${base.proposalId}:${revision}` };
  if (out.executable) delete out.nonExecutableReason;
  return out;
}

export function createProposalService(opts: { db: Db; intel: ProposalSource; now?: () => Date }) {
  const meetings = meetingStore(opts.db);
  const now = opts.now ?? (() => new Date());

  function meetingItems(): MeetingItem[] {
    try { return meetings.items({ statuses: ["open", "planned", "looks_done", "done", "dropped"], limit: 1000 }); } catch { return []; }
  }

  /** Per-read lookups shared by every proposal built in one request (items and desired outcome are per project). */
  type Context = { projects: Map<string, Project>; all: Project[]; byMeetingId: Map<string, MeetingItem>; quotes: string[]; items: Map<string, IntelItem[]>; desired: Map<string, string | null> };
  function context(): Context & { meetingItems: MeetingItem[] } {
    const all = opts.intel.portfolioProjects().map((p) => ({ ...p, path: projectKey(p.path) }));
    const items = meetingItems();
    return {
      projects: new Map(all.map((p) => [p.id, p])), all, meetingItems: items, byMeetingId: new Map(items.map((m) => [m.id, m])),
      quotes: items.map((m) => m.quote).filter((q) => q && q.trim().length >= 12), items: new Map(), desired: new Map(),
    };
  }
  function itemsOf(ctx: Context, projectId: string): IntelItem[] {
    let items = ctx.items.get(projectId);
    if (!items) {
      try { items = opts.intel.store.items(projectId); } catch { items = []; }
      ctx.items.set(projectId, items);
    }
    return items;
  }
  function desiredOf(ctx: Context, projectId: string): string | null {
    if (ctx.desired.has(projectId)) return ctx.desired.get(projectId) ?? null;
    let desired: string | null = null;
    try { desired = opts.intel.projectIntel(projectId).outcome?.desiredOutcome ?? null; } catch { desired = null; }
    ctx.desired.set(projectId, desired);
    return desired;
  }

  function fromObjective(o: Objective, ctx: Context): ObjectiveProposal {
    const { projects, all, byMeetingId, quotes } = ctx;
    const project = projects.get(o.projectId);
    const items = itemsOf(ctx, o.projectId);
    const targets = o.targetItemIds.map((id) => items.find((i) => i.id === id)).filter((i): i is IntelItem => !!i);
    const backing = targets.flatMap((t) => t.provenance.filter((p) => p.sourceKind === "meeting" && p.sourceId).map((p) => byMeetingId.get(p.sourceId ?? ""))).filter((m): m is MeetingItem => !!m);
    const desired = desiredOf(ctx, o.projectId);
    const s = (t: string, max: number) => sanitize(t, max, quotes);

    const workTexts = [...targets.flatMap((t) => [t.title, t.detail ?? "", ...t.acceptance]), ...backing.flatMap((m) => [m.text, m.deliverable ?? "", m.feature?.title ?? "", m.feature?.outcome ?? "", ...(m.feature?.acceptance ?? [])])];
    const related = project ? relatedProjects(project, all, workTexts) : [];
    const targetList: ProposalTarget[] = project?.path ? [
      { path: project.path, name: s(project.name, 120), daveProjectId: project.id, role: "primary" },
      ...related.map((r): ProposalTarget => ({ path: r.path, name: s(r.name, 120), daveProjectId: r.id, role: "related" })),
    ] : [];

    const dod = o.definitionOfDone.map((d) => s(d, 300)).filter(Boolean);
    const coderDod = dod.filter((d) => !HUMAN_DOD.test(d));
    const criteriaText = [...new Set(targets.flatMap((t) => t.acceptance).map((a) => s(a, 300)).filter(Boolean))];
    const criteria = (criteriaText.length ? criteriaText : coderDod.length ? coderDod : [s(`${o.objective} works as described`, 300)]).slice(0, 12);
    const acceptanceCriteria = criteria.map((text, i) => ({ id: `ac${i + 1}`, text }));
    const humanOnly = [...(o.humanOnly ? [s(o.objective, 300)] : []), ...dod.filter((d) => HUMAN_DOD.test(d))];

    const closed = targets.length > 0 && targets.every((t) => t.status === "done" || t.status === "dropped" || t.status === "obsolete");
    const blocked = o.blockers.some((b) => b.owner !== "me");
    const reason: NonExecutableReason | undefined = closed ? "closed" : o.humanOnly ? "human_only" : blocked ? "blocked" : !targetList.length ? "no_target" : undefined;

    const title = s(o.objective, 200);
    const outcome = s(desired ? `${o.objective}. This moves the project toward: ${desired}` : o.objective, 1000);
    const dependencies = [...new Set([...o.blockers.map((b) => s(`${b.owner === "me" ? "First" : b.owner === "client" ? "Waiting on the client" : "Waiting on a third party"}: ${b.text}`, 300)),
      ...targets.flatMap((t) => t.dependsOn).filter((id) => !o.targetItemIds.includes(id)).map((id) => items.find((i) => i.id === id)).filter((i): i is IntelItem => !!i && i.status !== "done")
        .map((i) => s(`First: ${i.title}`, 300))])];
    const uncertainties = [...new Set([...(o.uncertain ? [s(o.uncertain, 300)] : []), ...targets.filter((t) => t.basis === "inferred").map((t) => s(`Inferred, nobody confirmed it yet: ${t.title}`, 300)),
      ...(related.length ? [s(`Related projects were matched by name in the work description: ${related.map((r) => r.name).join(", ")}`, 300)] : [])])];

    const lines = [`Objective: ${title}`, `Outcome: ${outcome}`, `Why now: ${s(o.whyNow, 400)}`];
    if (o.dueDate) lines.push(`Date: ${o.dueDate}`);
    if (targetList.length) lines.push("Projects:", ...targetList.map((t) => `- ${t.name} (${t.role}): ${t.path}`));
    if (targets.length) lines.push("Items:", ...targets.map((t) => `- ${s(t.title, 200)}${t.detail && t.detail !== t.title ? `: ${s(t.detail, 400)}` : ""}`));
    lines.push("Acceptance criteria:", ...acceptanceCriteria.map((c) => `- ${c.id}: ${c.text}`));
    if (humanOnly.length) lines.push("Left to a person (do not attempt):", ...humanOnly.map((h) => `- ${h}`));
    lines.push("Constraints: stay within this objective and the listed projects; do not deploy, merge, push, change dependencies or credentials, or contact anyone outside; report what you changed and how you checked it so a person can verify it.");
    lines.push("", `DAVE-Objective: ${o.id}`, `DAVE-Items: ${o.targetItemIds.join(",")}`, `When you commit, add the trailer \`DAVE-Objective: ${o.id}\`.`);
    const context = sanitize(lines.join("\n"), 6000, quotes, true);

    const sourceRefs = o.evidence.map((e) => ({ kind: e.sourceKind, id: e.sourceId ?? hash("source", e.label), label: s(e.label, 160), observedAt: e.observedAt }));
    const updatedAt = [...targets.map((t) => t.updatedAt)].sort().at(-1) ?? now().toISOString();
    return finish({
      proposalId: o.id, title, outcome, basis: targets.length && targets.every((t) => t.basis === "confirmed") ? "confirmed" : "inferred",
      executable: !reason, ...(reason ? { nonExecutableReason: reason } : {}),
      targets: targetList, definitionOfDone: dod, acceptanceCriteria, context, dependencies, uncertainties, humanOnly, constraints: constraints(),
      sourceRefs, targetItemIds: [...o.targetItemIds], updatedAt,
    });
  }

  /** A tentative meeting idea: listed so the operator sees it, never executable. */
  function fromIdea(m: MeetingItem, projects: Map<string, Project>, quotes: string[]): ObjectiveProposal {
    const project = m.projectId ? projects.get(m.projectId) : undefined;
    const s = (t: string, max: number) => sanitize(t, max, quotes);
    const title = s(m.feature?.title ?? m.text, 200);
    const acceptanceCriteria = (m.feature?.acceptance ?? []).map((a, i) => ({ id: `ac${i + 1}`, text: s(a, 300) }));
    return finish({
      proposalId: tentativeId(m.id), title, outcome: s(m.feature?.outcome ?? m.text, 1000), basis: "inferred", executable: false, nonExecutableReason: "tentative",
      targets: project?.path ? [{ path: project.path, name: s(project.name, 120), daveProjectId: project.id, role: "primary" }] : [],
      definitionOfDone: [], acceptanceCriteria,
      context: sanitize(`Idea: ${title}\nOnly an idea mentioned in a meeting, not a promise. Nothing is to be built until the owner turns it into a commitment.`, 6000, quotes, true),
      dependencies: [], uncertainties: ["Mentioned as an idea, not agreed"], humanOnly: ["Decide whether this idea becomes a commitment"], constraints: constraints(),
      sourceRefs: [{ kind: "meeting", id: m.id, label: s(`${m.meetingTitle || "Meeting"}, ${m.meetingAt.slice(0, 10)}`, 160), observedAt: m.meetingAt || m.createdAt }],
      targetItemIds: [], updatedAt: m.updatedAt,
    });
  }

  const isIdea = (m: MeetingItem, projects: Map<string, Project>): boolean => m.strength === "tentative" && m.status === "open" && !!m.projectId && !projects.get(m.projectId)?.hidden;

  function list(): ObjectiveProposal[] {
    const ctx = context();
    const out = opts.intel.objectives().filter((o) => !ctx.projects.get(o.projectId)?.hidden).map((o) => fromObjective(o, ctx));
    out.push(...ctx.meetingItems.filter((m) => isIdea(m, ctx.projects)).map((m) => fromIdea(m, ctx.projects, ctx.quotes)));
    return out.sort((a, b) => Number(b.executable) - Number(a.executable) || a.proposalId.localeCompare(b.proposalId));
  }

  /** One proposal, built alone: the same result as finding it in list(), without building every other proposal. */
  function one(id: string): ObjectiveProposal | null {
    const ctx = context();
    const o = opts.intel.objectives().find((x) => x.id === id && !ctx.projects.get(x.projectId)?.hidden);
    if (o) return fromObjective(o, ctx);
    const m = ctx.meetingItems.find((x) => isIdea(x, ctx.projects) && tentativeId(x.id) === id);
    return m ? fromIdea(m, ctx.projects, ctx.quotes) : null;
  }

  return {
    list(): ObjectiveProposalList { return { schema: PROPOSAL_LIST_SCHEMA, generatedAt: now().toISOString(), proposals: list() }; },
    get(id: string): ObjectiveProposal | null { return ID.test(id) ? one(id) : null; },
    /**
     * Target item ids and project for an objective id, also after the objective left the ranking (its id is a hash of
     * project, category and target key, so commitment and build objectives can be recomputed from the stored items).
     */
    resolve(objectiveId: string): { projectId: string; itemIds: string[] } | null {
      if (!ID.test(objectiveId)) return null;
      const live = opts.intel.objectives().find((o) => o.id === objectiveId);
      if (live) return { projectId: live.projectId, itemIds: [...live.targetItemIds] };
      for (const p of opts.intel.portfolioProjects()) {
        let items: IntelItem[] = [];
        try { items = opts.intel.store.items(p.id); } catch { continue; }
        for (const i of items) for (const key of [`commitment:${i.id}`, `build:${i.id}`, `blocker:${i.id}`]) {
          for (const c of CATEGORIES) if (hash(p.id, "objective", c, key) === objectiveId) return { projectId: p.id, itemIds: [i.id] };
        }
      }
      return null;
    },
  };
}
export type ProposalService = ReturnType<typeof createProposalService>;

/** Proposal id for a tentative meeting idea: 16 hex, never an objective id. */
export const tentativeId = (meetingItemId: string): string => hash("tentative-idea", meetingItemId);
