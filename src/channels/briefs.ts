import { createHash } from "node:crypto";
import type { Db } from "../db/index.ts";
import { logChange, type ChangeOp } from "./changes.ts";
import { newId, subjectKey } from "./ids.ts";
import type { ChannelServices } from "./services.ts";
import type { Brief, BriefStatus, ConsolidateResponse, FeedbackClass, FeedbackItem, Party, SourceRef } from "./types.ts";
import { acceptanceViews, formatMoney } from "./acceptance.ts";
import { selectedDocuments } from "./work-extract.ts";
import { body, briefFromRow, checkPhase, feedbackFromRow, isObject, oneOf, outcomeName, PARTIES, requireChannel, text, tx, WorkError, type Row } from "./work-rows.ts";

/**
 * Feedback → goals and PRDs (PRD §8–9).
 * - Consolidation groups comments by underlying problem and classifies each. Only groups holding agreed work
 *   (missing_agreed or defect) become briefs, so the owner gets the smallest set of independently acceptable briefs;
 *   enhancements and new workflows stay in the private breakdown as possible next-phase work.
 * - Idempotent: every comment has a dedupe key (meeting item id or text hash). Re-running never duplicates items or
 *   briefs, never revives cancelled items and never revives a declined or future-phase brief.
 * - Briefs never contain private facts, commercials, other engagements or verbatim client quotes: the model is never
 *   shown private facts or commercials, and a deterministic guard drops any line that still leaks one.
 * - Versions share a lineage; revising supersedes the previous version (still readable with ?all=1). Owner edits
 *   are authoritative and survive later revisions. When work is underway (kept/delegated) the change note lists only
 *   new or changed requirements.
 * - Without the model: consolidation saves comments as 'unclear' in one group and drafts no brief; drafting and
 *   revising produce deterministic drafts from the current outcomes and evidence.
 */
export const FEEDBACK_CLASSES: readonly FeedbackClass[] = ["missing_agreed", "defect", "different_experience", "new_workflow", "unclear", "already_passed", "duplicate", "cancelled"];
const BRIEF_STATUSES: readonly Exclude<BriefStatus, "superseded">[] = ["draft", "kept", "delegated", "future_phase", "declined"];
const AGREED_WORK = new Set<FeedbackClass>(["missing_agreed", "defect"]);
const NO_REVIVE = new Set<BriefStatus>(["declined", "future_phase"]);
const DRAFT_NOTE = "_Draft brief. It does not authorize work, contact the client, accept terms, deploy a change or create an invoice._";

// ---------- PRD sections and rendering ----------
export type PrdSections = {
  whoBenefits: string; success: string; why: string; works: string[]; remains: string[]; boundaries: string[];
  dependencies: { text: string; party: Party }[]; scenarios: string[]; edgeCases: string[]; decisions: string[];
};
const PARTY_WORDS: Record<Party, string> = { me: "We provide", client: "Client provides", third_party: "Third party provides", unknown: "Owner not yet known" };
export function renderPrd(title: string, goal: string, s: PrdSections): string {
  const list = (xs: string[]) => (xs.length ? xs.map((x) => `- ${x}`) : ["- None known yet."]);
  return [
    `# ${title}`, "", `**Goal.** ${goal}`, "", DRAFT_NOTE, "",
    "## Who benefits", "", s.whoBenefits || "To be confirmed.", "",
    "## What success looks like", "", s.success || "To be confirmed.", "",
    "## Why it matters", "", s.why || "To be confirmed.", "",
    "## What already works", "", ...list(s.works), "",
    "## What remains", "", ...list(s.remains), "",
    "## Boundaries (outside this brief)", "", ...list(s.boundaries), "",
    "## Dependencies", "", ...list(s.dependencies.map((d) => `${PARTY_WORDS[d.party]}: ${d.text}`)), "",
    "## Acceptance scenarios", "", ...list(s.scenarios), "",
    "## Edge cases", "", ...list(s.edgeCases), "",
    "## Unresolved decisions", "", ...list(s.decisions), "",
  ].join("\n");
}
const str = (v: unknown, max: number): string => (typeof v === "string" ? v.trim().slice(0, max) : "");
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && !!x.trim()).map((x) => x.trim().slice(0, 1000)).slice(0, 30) : []);
export function validateSections(v: unknown): PrdSections | null {
  if (!isObject(v)) return null;
  return {
    whoBenefits: str(v.whoBenefits, 1000), success: str(v.success, 1500), why: str(v.why, 1500), works: strs(v.works), remains: strs(v.remains),
    boundaries: strs(v.boundaries), scenarios: strs(v.scenarios), edgeCases: strs(v.edgeCases), decisions: strs(v.decisions),
    dependencies: Array.isArray(v.dependencies) ? v.dependencies.filter(isObject).flatMap((d) => {
      const t = str(d.text, 500); if (!t) return [];
      return [{ text: t, party: (PARTIES as readonly string[]).includes(String(d.party)) ? d.party as Party : "unknown" as Party }];
    }).slice(0, 20) : [],
  };
}

// ---------- The leak guard ----------
const words = (t: string) => t.toLowerCase().normalize("NFKD").replace(/[^a-z0-9$.,]+/g, " ").split(" ").filter(Boolean);
function shingles(t: string, n: number): Set<string> {
  const w = words(t); const out = new Set<string>();
  for (let i = 0; i + n <= w.length; i++) out.add(w.slice(i, i + n).join(" "));
  return out;
}
export type Guard = { privateTexts: string[]; commercial: string[]; others: string[]; quoteShingles: Set<string> };
const QUOTE_N = 7;
export function buildGuard(db: Db, channelId: string, quotes: string[]): Guard {
  const channel = requireChannel(db, channelId);
  const privateTexts = (db.prepare("SELECT text FROM channel_facts WHERE channel_id = ? AND private = 1").all(channelId) as Row[]).map((r) => String(r.text).toLowerCase()).filter((t) => t.length >= 12);
  const commercial: string[] = [];
  for (const r of db.prepare("SELECT text, amount_cents FROM channel_terms WHERE channel_id = ? UNION ALL SELECT note AS text, amount_cents FROM channel_commercial_events WHERE channel_id = ?").all(channelId, channelId) as Row[]) {
    if (typeof r.text === "string" && r.text.length >= 12) commercial.push(r.text.toLowerCase());
    if (typeof r.amount_cents === "number" && r.amount_cents > 0) { commercial.push(formatMoney(r.amount_cents, "").toLowerCase()); commercial.push(formatMoney(r.amount_cents, "").replace(/\.00$/, "").toLowerCase()); }
  }
  const others = (db.prepare("SELECT name, client FROM channels WHERE id != ?").all(channelId) as Row[]).flatMap((r) => [String(r.name), r.client ? String(r.client) : ""])
    .filter((n) => n.length >= 3 && n.toLowerCase() !== channel.name.toLowerCase() && n.toLowerCase() !== (channel.client ?? "").toLowerCase()).map((n) => n.toLowerCase());
  const promises = (db.prepare("SELECT promise FROM channel_outcomes WHERE channel_id = ?").all(channelId) as Row[]).flatMap((r) => [...shingles(String(r.promise), QUOTE_N)]);
  const allowed = new Set(promises);
  const quoteShingles = new Set<string>();
  for (const q of quotes) for (const s of shingles(q, QUOTE_N)) if (!allowed.has(s)) quoteShingles.add(s);
  return { privateTexts, commercial, others, quoteShingles };
}
/** A quoted span of six or more words reads as a verbatim quote: briefs paraphrase instead. */
const QUOTED = /["“”][^"“”]*(?:\S+\s+){5,}[^"“”]*["“”]/;
function leaks(line: string, g: Guard): boolean {
  if (QUOTED.test(line)) return true;
  const l = line.toLowerCase();
  if (g.privateTexts.some((t) => l.includes(t))) return true;
  if (g.commercial.some((t) => (/^[\d,.]+$/.test(t) ? new RegExp(`(^|[^\\d,.])${t.replace(/[.]/g, "\\.")}($|[^\\d,])`).test(l) : l.includes(t)))) return true;
  if (g.others.some((t) => new RegExp(`\\b${t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).test(l))) return true;
  for (const s of shingles(line, QUOTE_N)) if (g.quoteShingles.has(s)) return true;
  return false;
}
/** Drops any line that leaks; returns the cleaned text and how many lines were dropped. */
export function scrub(textIn: string, g: Guard): { text: string; dropped: number } {
  const lines = textIn.split("\n"); const kept = lines.filter((l) => !leaks(l, g));
  return { text: kept.join("\n"), dropped: lines.length - kept.length };
}
function scrubSections(s: PrdSections, g: Guard): { sections: PrdSections; dropped: number } {
  let dropped = 0;
  const one = (t: string) => { if (leaks(t, g)) { dropped++; return ""; } return t; };
  const many = (xs: string[]) => xs.filter((x) => { const bad = leaks(x, g); if (bad) dropped++; return !bad; });
  const sections: PrdSections = {
    whoBenefits: one(s.whoBenefits), success: one(s.success), why: one(s.why), works: many(s.works), remains: many(s.remains), boundaries: many(s.boundaries),
    dependencies: s.dependencies.filter((d) => { const bad = leaks(d.text, g); if (bad) dropped++; return !bad; }),
    scenarios: many(s.scenarios), edgeCases: many(s.edgeCases), decisions: many(s.decisions),
  };
  return { sections, dropped };
}

// ---------- Context the model may see (never private facts, commercials or other channels) ----------
function briefContext(db: Db, channelId: string, phaseId: string | null): string {
  const channel = requireChannel(db, channelId);
  const views = acceptanceViews(db, channelId).filter((v) => !phaseId || v.phase?.id === phaseId);
  const lines: string[] = [`Engagement: ${channel.name} (${channel.kind})`];
  for (const v of views) {
    lines.push(`Phase: ${v.count.phaseName}. ${v.count.summary}`);
    for (const o of v.outcomes) lines.push(`- outcome id=${o.id} ${o.label ?? ""} [${o.basis}] ${o.promise} | verification: ${o.verification}: ${o.verificationWhy}${o.dependencies.length ? ` | dependencies: ${o.dependencies.map((d) => `${d.text} (${d.party})`).join("; ")}` : ""}${o.demonstration ? ` | demonstration: ${o.demonstration}` : ""}`);
    for (const o of v.outside) lines.push(`- OUTSIDE the agreed scope [${o.basis}] ${o.label ?? ""} ${o.promise}`);
  }
  const facts = db.prepare("SELECT kind, text, basis, party FROM channel_facts WHERE channel_id = ? AND status = 'current' AND private = 0 AND kind IN ('objective','home_run','direction','non_goal','dependency','date','decision','question','workflow','responsibility','context') ORDER BY created_at").all(channelId) as Row[];
  for (const f of facts) lines.push(`- fact ${String(f.kind)} [${String(f.basis)}${f.party ? `, ${String(f.party)}` : ""}] ${String(f.text)}`);
  return lines.join("\n");
}
const PRD_RULES = `A brief is a short standalone goal plus a self-contained PRD in sections:
"sections":{"whoBenefits":"","success":"","why":"","works":[],"remains":[],"boundaries":[],"dependencies":[{"text":"","party":"me|client|third_party|unknown"}],"scenarios":[],"edgeCases":[],"decisions":[]}
Rules: paraphrase, never quote the client verbatim; no private notes, fees, margins, invoices or other clients; separate why a problem matters from how someone suggested solving it; a promised investigation is not a promise to build; a discussed build stays optional (boundaries or decisions); keep each party's responsibility (a sample the client promised stays the client's); never claim work is complete; never invent tolerances, causes or dates; leave implementation choices open.`;

// ---------- Brief storage ----------
export function listBriefs(db: Db, channelId: string, all: boolean): Brief[] {
  requireChannel(db, channelId);
  return (db.prepare(`SELECT * FROM channel_briefs WHERE channel_id = ? ${all ? "" : "AND status != 'superseded'"} ORDER BY (SELECT MIN(b.rowid) FROM channel_briefs b WHERE b.lineage_id = channel_briefs.lineage_id), version`).all(channelId) as Row[]).map(briefFromRow);
}
function getBrief(db: Db, channelId: string, briefId: string): Brief {
  const row = db.prepare("SELECT * FROM channel_briefs WHERE id = ? AND channel_id = ?").get(briefId, channelId) as Row | undefined;
  if (!row) throw new WorkError(404, "Unknown brief");
  return briefFromRow(row);
}
function latestOfLineage(db: Db, channelId: string, lineageId: string): Brief | null {
  const row = db.prepare("SELECT * FROM channel_briefs WHERE channel_id = ? AND lineage_id = ? ORDER BY version DESC LIMIT 1").get(channelId, lineageId) as Row | undefined;
  return row ? briefFromRow(row) : null;
}
type Draft = { title: string; goal: string; prd: string; outcomeIds: string[]; feedbackIds: string[] };
function insertBrief(db: Db, channelId: string, phaseId: string | null, d: Draft, at: string, ops: ChangeOp[]): Brief {
  const id = newId("brief");
  db.prepare(`INSERT INTO channel_briefs (id, lineage_id, version, channel_id, phase_id, title, goal, prd, status, change_note, outcome_ids_json, feedback_ids_json, owner_edited, created_at, updated_at)
    VALUES (?,?,1,?,?,?,?,?, 'draft', NULL, ?, ?, 0, ?, ?)`).run(id, id, channelId, phaseId, d.title.slice(0, 200), d.goal.slice(0, 2000), d.prd.slice(0, 60000), JSON.stringify(d.outcomeIds), JSON.stringify(d.feedbackIds), at, at);
  ops.push({ table: "channel_briefs", id, before: null });
  return getBrief(db, channelId, id);
}
/** Owner edits are authoritative: every line the owner's version had survives a revision. */
function preserveOwnerEdits(prev: Brief, prd: string): string {
  if (!prev.ownerEdited) return prd;
  const have = new Set(prd.split("\n").map((l) => l.trim()));
  const keep = prev.prd.split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#") && l !== DRAFT_NOTE && !have.has(l));
  return keep.length ? `${prd.trimEnd()}\n\n## Kept from your edits\n\n${keep.join("\n")}\n` : prd;
}
function addedLines(prevPrd: string, nextPrd: string): string[] {
  const before = new Set(prevPrd.split("\n").map((l) => l.trim()));
  return nextPrd.split("\n").map((l) => l.trim()).filter((l) => l.startsWith("- ") && l !== "- None known yet." && !before.has(l)).map((l) => l.slice(2));
}
function insertVersion(db: Db, prev: Brief, d: Draft & { changeNote: string | null; ownerEdited: boolean }, at: string, ops: ChangeOp[]): Brief {
  const id = newId("brief");
  const underway = prev.status === "kept" || prev.status === "delegated";
  let changeNote = d.changeNote;
  if (underway) {
    const added = addedLines(prev.prd, d.prd);
    changeNote = added.length ? `Work is underway. New or changed requirements only:\n${added.map((a) => `- ${a}`).join("\n")}` : "Work is underway. No new or changed requirements.";
  }
  db.prepare(`INSERT INTO channel_briefs (id, lineage_id, version, channel_id, phase_id, title, goal, prd, status, change_note, outcome_ids_json, feedback_ids_json, owner_edited, created_at, updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(id, prev.lineageId, prev.version + 1, prev.channelId, prev.phaseId, d.title.slice(0, 200), d.goal.slice(0, 2000), d.prd.slice(0, 60000),
    prev.status, changeNote?.slice(0, 4000) ?? null, JSON.stringify(d.outcomeIds), JSON.stringify(d.feedbackIds), d.ownerEdited ? 1 : 0, at, at);
  db.prepare("UPDATE channel_briefs SET status = 'superseded', updated_at = ? WHERE id = ?").run(at, prev.id);
  ops.push({ table: "channel_briefs", id: prev.id, before: { status: prev.status, updated_at: prev.updatedAt } }, { table: "channel_briefs", id, before: null });
  return getBrief(db, prev.channelId, id);
}

// ---------- Deterministic draft (no model) ----------
function deterministicSections(db: Db, channelId: string, phaseId: string | null, instruction: string): { sections: PrdSections; outcomeIds: string[] } {
  const channel = requireChannel(db, channelId);
  const views = acceptanceViews(db, channelId).filter((v) => !phaseId || v.phase?.id === phaseId);
  const counted = views.flatMap((v) => v.outcomes); const outside = views.flatMap((v) => v.outside);
  const iw = new Set(words(instruction).filter((w) => w.length > 3));
  const relevant = counted.filter((o) => words(`${o.label ?? ""} ${o.promise}`).some((w) => iw.has(w)));
  const focus = relevant.length ? relevant : counted.filter((o) => o.verification !== "verified");
  return {
    outcomeIds: focus.map((o) => o.id),
    sections: {
      whoBenefits: channel.kind === "internal" ? "The people who use this product." : "The client's users who rely on the agreed outcomes below.",
      success: focus.length ? focus.map((o) => `${outcomeName(o)}: ${o.promise}`).join(" ") : instruction,
      why: "It is part of what was agreed for this phase, and acceptance depends on showing it under the agreed conditions.",
      works: counted.filter((o) => o.verification === "verified").map((o) => `${outcomeName(o)}: ${o.verificationWhy}`),
      remains: [...focus.filter((o) => o.verification !== "verified").map((o) => `${outcomeName(o)}: ${o.verificationWhy}`), `Requested: ${instruction}`],
      boundaries: [...outside.map((o) => `${outcomeName(o)} (${o.basis}, not part of the agreed scope)`), "Sending anything to the client or claiming acceptance"],
      dependencies: focus.flatMap((o) => o.dependencies),
      scenarios: focus.map((o) => (o.demonstration ? `${outcomeName(o)}: ${o.demonstration}${o.demonstrationSuggested ? " (suggested check)" : ""}` : `${outcomeName(o)}: show it on the agreed version and environment.`)),
      edgeCases: [],
      decisions: (db.prepare("SELECT text FROM channel_facts WHERE channel_id = ? AND status = 'current' AND private = 0 AND kind = 'question'").all(channelId) as Row[]).map((r) => String(r.text)),
    },
  };
}

type ModelBrief = { title: string; goal: string; sections: PrdSections; outcomeIds: string[]; feedbackIds: string[]; changeNote: string | null };
function validateModelBrief(v: unknown): ModelBrief | null {
  if (!isObject(v)) return null;
  const goal = str(v.goal, 600); const sections = validateSections(v.sections);
  if (!goal || !sections) return null;
  return { title: str(v.title, 200), goal, sections, outcomeIds: strs(v.outcomeIds), feedbackIds: strs(v.feedbackIds), changeNote: str(v.changeNote, 2000) || null };
}
function validIds(db: Db, table: "channel_outcomes" | "channel_feedback", channelId: string, ids: string[]): string[] {
  return ids.filter((id) => db.prepare(`SELECT id FROM ${table} WHERE id = ? AND channel_id = ?`).get(id, channelId));
}

export async function draftBrief(services: ChannelServices, channelId: string, input: unknown): Promise<Brief & { interpreted: boolean }> {
  const { db } = services; requireChannel(db, channelId);
  const b = body(input);
  const instruction = text(b.instruction, "instruction", 4000, true);
  const titleIn = text(b.title, "title", 200) ?? null;
  const phaseId = checkPhase(db, channelId, b.phaseId) ?? null;
  const guard = buildGuard(db, channelId, []);
  const result = await services.model.json({
    operation: "channel-brief-draft",
    system: `You draft one brief for a client engagement from the owner's instruction and the current account. ${PRD_RULES}\nReturn JSON only: {"title":"","goal":"","sections":{...},"outcomeIds":[],"feedbackIds":[]}`,
    user: `Owner instruction (authoritative): ${instruction}\n${titleIn ? `Title: ${titleIn}\n` : ""}\nCurrent account:\n${briefContext(db, channelId, phaseId)}`,
  }, validateModelBrief);
  const at = services.now().toISOString();
  let draft: Draft; let interpreted = false;
  if (result.ok) {
    interpreted = true;
    const m = result.value;
    const { sections } = scrubSections(m.sections, guard);
    const title = titleIn ?? (m.title || instruction.slice(0, 80));
    const goal = leaks(m.goal, guard) ? instruction.slice(0, 600) : m.goal;
    draft = { title, goal, prd: renderPrd(title, goal, sections), outcomeIds: validIds(db, "channel_outcomes", channelId, m.outcomeIds), feedbackIds: validIds(db, "channel_feedback", channelId, m.feedbackIds) };
  } else {
    const d = deterministicSections(db, channelId, phaseId, instruction);
    const title = titleIn ?? instruction.split(/[.!?\n]/)[0]!.slice(0, 80);
    const goal = instruction.split(/(?<=[.!?])\s/)[0]!.slice(0, 600);
    draft = { title, goal, prd: renderPrd(title, goal, d.sections), outcomeIds: d.outcomeIds, feedbackIds: [] };
  }
  const brief = tx(db, () => {
    const ops: ChangeOp[] = [];
    const created = insertBrief(db, channelId, phaseId, draft, at, ops);
    logChange(db, { channelId, kind: "brief", summary: `Drafted brief: ${draft.title}`, at, ops });
    return created;
  });
  return { ...brief, interpreted };
}

export function patchBrief(services: ChannelServices, channelId: string, briefId: string, input: unknown): Brief {
  const { db } = services; requireChannel(db, channelId);
  const prev = getBrief(db, channelId, briefId);
  if (prev.status === "superseded") throw new WorkError(409, "This version was superseded; edit the latest version");
  const b = body(input);
  const next: Record<string, string | number> = {};
  const status = oneOf(b.status, BRIEF_STATUSES, "status"); if (status) next.status = status;
  const title = text(b.title, "title", 200); if (title) next.title = title;
  const goal = text(b.goal, "goal", 2000); if (goal) next.goal = goal;
  if (b.prd !== undefined) { if (typeof b.prd !== "string" || b.prd.length > 60000) throw new WorkError(400, "Invalid prd"); next.prd = b.prd; }
  const row = db.prepare("SELECT * FROM channel_briefs WHERE id = ?").get(briefId) as Row;
  const changed = Object.entries(next).filter(([c, v]) => row[c] !== v);
  if (!changed.length) return prev;
  const edited = changed.some(([c]) => c === "goal" || c === "prd" || c === "title");
  const at = services.now().toISOString();
  const cols = [...changed.map(([c]) => c), ...(edited ? ["owner_edited"] : []), "updated_at"];
  const values = [...changed.map(([, v]) => v), ...(edited ? [1] : []), at];
  tx(db, () => {
    db.prepare(`UPDATE channel_briefs SET ${cols.map((c) => `${c} = ?`).join(", ")} WHERE id = ?`).run(...values, briefId);
    logChange(db, { channelId, kind: "brief", summary: status && !edited ? `Brief "${prev.title}" marked ${status.replace("_", " ")}` : `Edited brief "${prev.title}"`, at,
      ops: [{ table: "channel_briefs", id: briefId, before: Object.fromEntries(cols.map((c) => [c, row[c] as string | number | null])) }] });
  });
  return getBrief(db, channelId, briefId);
}

export async function reviseBrief(services: ChannelServices, channelId: string, briefId: string, input: unknown): Promise<Brief & { interpreted: boolean }> {
  const { db } = services; requireChannel(db, channelId);
  const prev = getBrief(db, channelId, briefId);
  if (prev.status === "superseded") throw new WorkError(409, "This version was superseded; revise the latest version");
  const instruction = text(body(input).instruction, "instruction", 4000, true);
  const guard = buildGuard(db, channelId, []);
  const underway = prev.status === "kept" || prev.status === "delegated";
  const result = await services.model.json({
    operation: "channel-brief-revise",
    system: `You revise one brief. Keep everything not affected by the instruction. ${prev.ownerEdited ? "The current text includes the owner's own edits: they are authoritative; keep them unless the instruction changes them. " : ""}${underway ? "Work is underway: changeNote lists ONLY new or changed requirements. " : ""}${PRD_RULES}\nReturn JSON only: {"title":"","goal":"","sections":{...},"outcomeIds":[],"feedbackIds":[],"changeNote":""}`,
    user: `Owner instruction (authoritative): ${instruction}\n\nCurrent brief (v${prev.version}):\nTitle: ${prev.title}\nGoal: ${prev.goal}\n${prev.prd}\n\nCurrent account:\n${briefContext(db, channelId, prev.phaseId)}`,
  }, validateModelBrief);
  const at = services.now().toISOString();
  let d: Draft & { changeNote: string | null; ownerEdited: boolean }; let interpreted = false;
  if (result.ok) {
    interpreted = true;
    const m = result.value;
    const { sections } = scrubSections(m.sections, guard);
    const title = m.title || prev.title;
    const goal = prev.ownerEdited && !/\bgoal\b/i.test(instruction) ? prev.goal : leaks(m.goal, guard) ? prev.goal : m.goal;
    d = {
      title, goal, prd: preserveOwnerEdits(prev, renderPrd(title, goal, sections)), changeNote: m.changeNote ?? `Revised: ${instruction}`, ownerEdited: prev.ownerEdited,
      outcomeIds: [...new Set([...prev.outcomeIds, ...validIds(db, "channel_outcomes", channelId, m.outcomeIds)])], feedbackIds: [...new Set([...prev.feedbackIds, ...validIds(db, "channel_feedback", channelId, m.feedbackIds)])],
    };
  } else {
    d = { title: prev.title, goal: prev.goal, prd: appendToSection(prev.prd, "## What remains", [`Requested: ${instruction}`]), changeNote: `New requirement: ${instruction}`, ownerEdited: prev.ownerEdited, outcomeIds: prev.outcomeIds, feedbackIds: prev.feedbackIds };
  }
  const brief = tx(db, () => {
    const ops: ChangeOp[] = [];
    const v = insertVersion(db, prev, d, at, ops);
    logChange(db, { channelId, kind: "brief", summary: `Revised brief "${prev.title}" (v${v.version})`, at, ops });
    return v;
  });
  return { ...brief, interpreted };
}

function appendToSection(prd: string, heading: string, items: string[]): string {
  const lines = prd.split("\n");
  const at = lines.findIndex((l) => l.trim() === heading);
  const add = items.map((i) => `- ${i}`);
  if (at < 0) return `${prd.trimEnd()}\n\n${heading}\n\n${add.join("\n")}\n`;
  let end = at + 1;
  while (end < lines.length && !lines[end]!.startsWith("## ")) end++;
  const body2 = lines.slice(at + 1, end).filter((l) => l.trim() !== "- None known yet.");
  while (body2.length && !body2[body2.length - 1]!.trim()) body2.pop();
  return [...lines.slice(0, at + 1), ...body2, ...add, "", ...lines.slice(end)].join("\n");
}

// ---------- Feedback consolidation ----------
type Comment = { cid: string; text: string; refs: SourceRef[]; dedupeKey: string; quote: string | null };
const hash = (t: string) => createHash("sha256").update(words(t).join(" ")).digest("hex").slice(0, 24);
function splitComments(t: string): string[] {
  return t.split(/\r?\n/).map((l) => l.replace(/^\s*(?:[-*•·–]|\d+[.)]|\[[ x]\])\s*/i, "").trim()).filter((l) => words(l).length >= 2).map((l) => l.slice(0, 3900));
}

type ModelConsolidation = {
  items: { c: string; classification: FeedbackClass; group: string; outcomeId: string | null; cancels: string[] }[];
  groups: { key: string; title: string; brief: boolean; lineageId: string | null; goal: string; sections: PrdSections | null; changeNote: string | null }[];
};
function validateConsolidation(v: unknown): ModelConsolidation | null {
  if (!isObject(v) || !Array.isArray(v.items) || !Array.isArray(v.groups)) return null;
  return {
    items: v.items.filter(isObject).flatMap((i) => {
      const c = str(i.c, 40); const cls = (FEEDBACK_CLASSES as readonly string[]).includes(String(i.classification)) ? i.classification as FeedbackClass : null;
      return c && cls ? [{ c, classification: cls, group: str(i.group, 120) || "unsorted", outcomeId: str(i.outcomeId, 40) || null, cancels: strs(i.cancels) }] : [];
    }),
    groups: v.groups.filter(isObject).flatMap((g) => {
      const key = str(g.key, 120); if (!key) return [];
      return [{ key, title: str(g.title, 200) || key, brief: g.brief === true, lineageId: str(g.lineageId, 40) || null, goal: str(g.goal, 600), sections: g.sections === undefined ? null : validateSections(g.sections), changeNote: str(g.changeNote, 2000) || null }];
    }),
  };
}
const CONSOLIDATE_SYSTEM = `You consolidate client feedback for one engagement. Group comments by UNDERLYING PROBLEM (not by wording) and classify each:
missing_agreed (an agreed capability is missing), defect (delivered behaviour fails under agreed conditions), different_experience (a user wants something different; an unapproved enhancement), new_workflow (genuinely new; possible next phase), unclear, already_passed (the agreed check already passed), duplicate (repeats another comment), cancelled (an explicit cancellation or reversal; list the cancelled comment ids or existing feedback ids in "cancels").
Mark brief=true only for groups that are independently acceptable agreed work; produce the SMALLEST set of briefs that could be delegated and accepted independently, never a fixed number. Keep every distinct agreed detail in the brief. To fold a group into an existing brief, set lineageId.
${PRD_RULES}
Return JSON only: {"items":[{"c":"c1","classification":"...","group":"export-totals","outcomeId":null,"cancels":[]}],"groups":[{"key":"export-totals","title":"","brief":true,"lineageId":null,"goal":"","sections":{...},"changeNote":null}]}`;

export function listFeedback(db: Db, channelId: string): FeedbackItem[] {
  requireChannel(db, channelId);
  return (db.prepare("SELECT * FROM channel_feedback WHERE channel_id = ? ORDER BY created_at, rowid").all(channelId) as Row[]).map(feedbackFromRow);
}

export async function consolidateFeedback(services: ChannelServices, channelId: string, input: unknown): Promise<ConsolidateResponse> {
  const { db } = services; requireChannel(db, channelId);
  const b = body(input);
  const phaseId = checkPhase(db, channelId, b.phaseId) ?? null;
  const at = services.now().toISOString();
  const comments: Comment[] = [];
  const pasted = text(b.text, "text", 60000);
  if (pasted) for (const t of splitComments(pasted)) comments.push({ cid: "", text: t, quote: t, dedupeKey: `text:${hash(t)}`, refs: [{ kind: "owner", ref: null, locator: null, label: "Pasted feedback", at, link: null }] });
  const context: string[] = [];
  if (b.recordingIds !== undefined) {
    if (!Array.isArray(b.recordingIds) || b.recordingIds.length > 20 || b.recordingIds.some((r) => typeof r !== "string" || !r || r.length > 200)) throw new WorkError(400, "Invalid recordingIds");
    for (const rid of b.recordingIds as string[]) {
      const detail = services.meetings.detail(rid);
      if (!detail) throw new WorkError(404, "Unknown meeting");
      const when = detail.startedAt ?? detail.createdAt;
      if (detail.summary) context.push(`Meeting "${detail.title}" (${when.slice(0, 10)}): ${detail.summary.overview}`);
      const items = detail.items.length ? detail.items : services.meetings.items({ recordingId: rid, limit: 500 });
      for (const it of items) {
        const mm = `${Math.floor(it.atSeconds / 60)}:${String(Math.floor(it.atSeconds % 60)).padStart(2, "0")}`;
        comments.push({ cid: "", text: `${it.text}${it.speakerRole === "client" ? " (client)" : it.speakerRole === "me" ? " (you)" : ""}`.slice(0, 3900), quote: it.quote || null, dedupeKey: `meeting:${it.id}`,
          refs: [{ kind: "meeting", ref: rid, locator: mm, label: detail.title, at: when, link: `#library?rec=${encodeURIComponent(rid)}` }] });
      }
    }
  }
  if (b.documentIds !== undefined) {
    for (const d of selectedDocuments(services, channelId, b.documentIds)) {
      if (!d.text) continue;
      for (const t of splitComments(d.text).slice(0, 200)) comments.push({ cid: "", text: t, quote: t, dedupeKey: `doc:${d.id}:${hash(t)}`, refs: [{ kind: "document", ref: d.id, locator: null, label: d.label, at: null, link: null }] });
    }
  }
  if (!comments.length) throw new WorkError(400, "Paste feedback or choose a meeting or document");
  const unique = [...new Map(comments.map((c) => [c.dedupeKey, c])).values()].slice(0, 300);
  unique.forEach((c, i) => { c.cid = `c${i + 1}`; });
  const existing = new Map((db.prepare("SELECT * FROM channel_feedback WHERE channel_id = ?").all(channelId) as Row[]).map((r) => [String(r.dedupe_key), r]));
  const guard = buildGuard(db, channelId, unique.map((c) => c.quote ?? "").filter(Boolean));
  const fresh = unique.filter((c) => !existing.has(c.dedupeKey));

  const result = await services.model.json({
    operation: "channel-feedback-consolidate", system: CONSOLIDATE_SYSTEM, maxOutputBytes: 60_000,
    user: `Comments:\n${unique.map((c) => { const e = existing.get(c.dedupeKey); return `${c.cid}: ${c.text}${e ? ` [already recorded as ${String(e.classification)}${e.status !== "current" ? `, ${String(e.status)}` : ""}]` : ""}`; }).join("\n")}
${context.length ? `\nMeeting summaries:\n${context.join("\n")}` : ""}
\nEarlier feedback (ids usable in "cancels"):\n${[...existing.values()].filter((r) => r.status === "current").map((r) => `${String(r.id)}: ${String(r.text)} [${String(r.classification)}]`).join("\n") || "(none)"}
\nExisting briefs:\n${listBriefs(db, channelId, false).map((x) => `lineageId=${x.lineageId} "${x.title}" [${x.status}]`).join("\n") || "(none)"}
\nCurrent account:\n${briefContext(db, channelId, phaseId)}`,
  }, validateConsolidation);

  const ops: ChangeOp[] = [];
  const touched = new Map<string, Row | { id: string }>(); // dedupeKey -> row id
  const briefs: Brief[] = [];
  let dropped = 0;
  if (!result.ok) {
    tx(db, () => {
      for (const c of fresh) {
        const id = newId("feedback");
        db.prepare("INSERT INTO channel_feedback (id, channel_id, text, refs_json, classification, group_key, dedupe_key, outcome_id, brief_lineage_id, status, created_at) VALUES (?,?,?,?, 'unclear', 'unsorted', ?, NULL, NULL, 'current', ?)")
          .run(id, channelId, c.text, JSON.stringify(c.refs), c.dedupeKey, at);
        ops.push({ table: "channel_feedback", id, before: null });
      }
      if (ops.length) logChange(db, { channelId, kind: "review", summary: `Saved ${ops.length} feedback comment${ops.length === 1 ? "" : "s"} unsorted`, at, ops, material: false });
    });
    const items = unique.map((c) => feedbackFromRow(db.prepare("SELECT * FROM channel_feedback WHERE channel_id = ? AND dedupe_key = ?").get(channelId, c.dedupeKey) as Row));
    const why = result.reason === "not_connected" ? "ChatGPT isn't connected" : "DAVE could not interpret the feedback just now";
    return { items, briefs: [], interpreted: false, summary: fresh.length ? `${why}, so DAVE saved ${plural(fresh.length, "comment")} unsorted and drafted no brief. Nothing was classified or assigned.` : `${why}, so nothing new was saved and no brief was drafted.` };
  }

  const m = result.value;
  const byCid = new Map(unique.map((c) => [c.cid, c]));
  const outcomes = new Set((db.prepare("SELECT id FROM channel_outcomes WHERE channel_id = ?").all(channelId) as Row[]).map((r) => String(r.id)));
  let cancelledCount = 0;
  tx(db, () => {
    // 1. Store comments (new ones) and reclassify still-unsorted ones; never touch cancelled or briefed items.
    for (const it of m.items) {
      const c = byCid.get(it.c); if (!c) continue;
      const groupKey = subjectKey(it.group);
      const outcomeId = it.outcomeId && outcomes.has(it.outcomeId) ? it.outcomeId : null;
      const prev = existing.get(c.dedupeKey);
      if (prev) {
        touched.set(c.dedupeKey, prev);
        if (prev.classification === "unclear" && prev.status === "current" && prev.brief_lineage_id === null && it.classification !== "unclear") {
          db.prepare("UPDATE channel_feedback SET classification = ?, group_key = ?, outcome_id = ?, status = ? WHERE id = ?").run(it.classification, groupKey, outcomeId, it.classification === "cancelled" ? "cancelled" : "current", String(prev.id));
          ops.push({ table: "channel_feedback", id: String(prev.id), before: { classification: "unclear", group_key: String(prev.group_key), outcome_id: (prev.outcome_id as string | null) ?? null, status: "current" } });
          touched.set(c.dedupeKey, { id: String(prev.id) });
        }
        continue;
      }
      if (touched.has(c.dedupeKey)) continue;
      const id = newId("feedback");
      db.prepare("INSERT INTO channel_feedback (id, channel_id, text, refs_json, classification, group_key, dedupe_key, outcome_id, brief_lineage_id, status, created_at) VALUES (?,?,?,?,?,?,?,?, NULL, ?, ?)")
        .run(id, channelId, c.text, JSON.stringify(c.refs), it.classification, groupKey, c.dedupeKey, outcomeId, it.classification === "cancelled" ? "cancelled" : "current", at);
      ops.push({ table: "channel_feedback", id, before: null });
      touched.set(c.dedupeKey, { id });
    }
    // Comments the model skipped are still kept (unclear), so nothing is lost.
    for (const c of fresh) {
      if (touched.has(c.dedupeKey)) continue;
      const id = newId("feedback");
      db.prepare("INSERT INTO channel_feedback (id, channel_id, text, refs_json, classification, group_key, dedupe_key, outcome_id, brief_lineage_id, status, created_at) VALUES (?,?,?,?, 'unclear', 'unsorted', ?, NULL, NULL, 'current', ?)")
        .run(id, channelId, c.text, JSON.stringify(c.refs), c.dedupeKey, at);
      ops.push({ table: "channel_feedback", id, before: null });
      touched.set(c.dedupeKey, { id });
    }
    const rowOf = (key: string) => db.prepare("SELECT * FROM channel_feedback WHERE channel_id = ? AND dedupe_key = ?").get(channelId, key) as Row;
    // 2. Explicit cancellations: preserved, and never revived by a later run.
    const cancelledByLineage = new Map<string, string[]>();
    for (const it of m.items.filter((x) => x.classification === "cancelled" && x.cancels.length)) {
      for (const target of it.cancels) {
        const row = target.startsWith("cq-") ? db.prepare("SELECT * FROM channel_feedback WHERE id = ? AND channel_id = ?").get(target, channelId) as Row | undefined
          : byCid.get(target) ? rowOf(byCid.get(target)!.dedupeKey) : undefined;
        if (!row || row.status !== "current") continue;
        db.prepare("UPDATE channel_feedback SET status = 'cancelled' WHERE id = ?").run(String(row.id));
        ops.push({ table: "channel_feedback", id: String(row.id), before: { status: "current" } });
        cancelledCount++;
        if (row.brief_lineage_id) cancelledByLineage.set(String(row.brief_lineage_id), [...(cancelledByLineage.get(String(row.brief_lineage_id)) ?? []), String(row.text)]);
      }
    }
    // 3. Groups of agreed work become briefs (or fold into an existing lineage). Declined/future-phase lineages stay closed.
    const groupRows = new Map<string, Row[]>();
    for (const it of m.items) {
      const c = byCid.get(it.c); if (!c) continue;
      const row = rowOf(c.dedupeKey);
      const k = subjectKey(it.group);
      groupRows.set(k, [...(groupRows.get(k) ?? []), row]);
    }
    const freshKeys = new Set(fresh.map((c) => c.dedupeKey));
    for (const g of m.groups) {
      const rows = (groupRows.get(subjectKey(g.key)) ?? []).filter((r) => r.status === "current");
      const work = rows.filter((r) => AGREED_WORK.has(r.classification as FeedbackClass));
      if (!g.brief || !work.length) continue;
      // The same underlying problem keeps its lineage across runs: via the model's pick, these comments, or earlier comments in the group.
      const earlier = (db.prepare("SELECT DISTINCT brief_lineage_id AS l FROM channel_feedback WHERE channel_id = ? AND group_key = ? AND brief_lineage_id IS NOT NULL").all(channelId, subjectKey(g.key)) as Row[]).map((r) => String(r.l));
      const lineageIds = [...new Set([g.lineageId, ...rows.map((r) => r.brief_lineage_id as string | null), ...earlier].filter((x): x is string => !!x))];
      const lineage = lineageIds.map((l) => latestOfLineage(db, channelId, l)).find((x): x is Brief => !!x) ?? null;
      if (lineage && NO_REVIVE.has(lineage.status)) continue;
      const newRows = rows.filter((r) => freshKeys.has(String(r.dedupe_key)) || r.brief_lineage_id === null);
      if (lineage && !newRows.length) continue; // nothing new for an existing brief: no duplicate, no new version
      const sections = g.sections ?? null;
      const s = sections ? scrubSections(sections, guard) : null; if (s) dropped += s.dropped;
      const title = g.title.slice(0, 200);
      const goal = g.goal && !leaks(g.goal, guard) ? g.goal : `Deliver ${title} as agreed.`;
      const feedbackIds = rows.map((r) => String(r.id));
      const outcomeIds = [...new Set(rows.map((r) => r.outcome_id as string | null).filter((x): x is string => !!x))];
      let brief: Brief;
      if (lineage) {
        const prd = s ? preserveOwnerEdits(lineage, renderPrd(lineage.title, lineage.ownerEdited ? lineage.goal : goal, s.sections))
          : appendToSection(lineage.prd, "## What remains", newRows.map((r) => String(r.text)).filter((t) => !leaks(t, guard)));
        brief = insertVersion(db, lineage, {
          title: lineage.title, goal: lineage.ownerEdited ? lineage.goal : goal, prd, ownerEdited: lineage.ownerEdited,
          changeNote: g.changeNote ?? `Added from new feedback: ${newRows.length} comment${newRows.length === 1 ? "" : "s"}.`,
          outcomeIds: [...new Set([...lineage.outcomeIds, ...outcomeIds])], feedbackIds: [...new Set([...lineage.feedbackIds, ...feedbackIds])],
        }, at, ops);
      } else {
        const sec = s?.sections ?? { whoBenefits: "", success: goal, why: "", works: [], remains: work.map((r) => String(r.text)).filter((t) => !leaks(t, guard)), boundaries: [], dependencies: [], scenarios: [], edgeCases: [], decisions: [] };
        brief = insertBrief(db, channelId, phaseId, { title, goal, prd: renderPrd(title, goal, sec), outcomeIds, feedbackIds }, at, ops);
      }
      briefs.push(brief);
      for (const r of rows.filter((x) => x.brief_lineage_id !== brief.lineageId)) {
        db.prepare("UPDATE channel_feedback SET brief_lineage_id = ? WHERE id = ?").run(brief.lineageId, String(r.id));
        ops.push({ table: "channel_feedback", id: String(r.id), before: { brief_lineage_id: (r.brief_lineage_id as string | null) ?? null } });
      }
      cancelledByLineage.delete(brief.lineageId);
    }
    // 4. A cancellation that hits an open brief adds a new version recording it (the requirement is not silently dropped).
    for (const [lineageId, texts] of cancelledByLineage) {
      const lineage = latestOfLineage(db, channelId, lineageId);
      if (!lineage || NO_REVIVE.has(lineage.status) || lineage.status === "superseded") continue;
      const safe = texts.filter((t) => !leaks(t, guard));
      briefs.push(insertVersion(db, lineage, {
        title: lineage.title, goal: lineage.goal, prd: appendToSection(lineage.prd, "## Boundaries (outside this brief)", safe.map((t) => `Cancelled by the client on ${at.slice(0, 10)}: ${t}`)),
        changeNote: `Cancelled: ${safe.join("; ") || "a requirement"}.`, ownerEdited: lineage.ownerEdited, outcomeIds: lineage.outcomeIds, feedbackIds: lineage.feedbackIds,
      }, at, ops));
    }
    if (ops.length) logChange(db, { channelId, kind: "review", summary: `Consolidated feedback: ${plural(fresh.length, "new comment")}, ${plural(briefs.length, "brief")}`, at, ops });
  });

  const items = unique.map((c) => feedbackFromRow(db.prepare("SELECT * FROM channel_feedback WHERE channel_id = ? AND dedupe_key = ?").get(channelId, c.dedupeKey) as Row));
  const count = (cls: FeedbackClass) => items.filter((i) => i.classification === cls).length;
  const parts = [`${cap(plural(items.length, "comment"))} reviewed${fresh.length < items.length ? ` (${numberOf(items.length - fresh.length)} already recorded)` : ""}.`];
  const notes = [
    count("already_passed") && `${numberOf(count("already_passed"))} already passed the agreed check`,
    count("duplicate") && `${numberOf(count("duplicate"))} repeated others`,
    (count("cancelled") || cancelledCount) && `${numberOf(Math.max(count("cancelled"), cancelledCount))} cancellation${Math.max(count("cancelled"), cancelledCount) === 1 ? "" : "s"} preserved`,
    (count("new_workflow") + count("different_experience")) && `${numberOf(count("new_workflow") + count("different_experience"))} kept separately as possible enhancements or next-phase work`,
    count("unclear") && `${numberOf(count("unclear"))} still unclear`,
  ].filter(Boolean) as string[];
  if (notes.length) parts.push(`${cap(notes.join("; "))}.`);
  parts.push(briefs.length ? `${cap(plural(briefs.length, "brief"))}: ${briefs.map((x) => `${x.title}${x.version > 1 ? ` (v${x.version})` : ""}`).join(", ")}.` : "No new brief needed.");
  if (dropped) parts.push(`Left out ${plural(dropped, "line")} that quoted the client or touched private material.`);
  return { items, briefs, summary: parts.join(" "), interpreted: true };
}
const NUM = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve"];
const numberOf = (n: number) => (n < NUM.length ? NUM[n]! : String(n));
const plural = (n: number, w: string) => `${numberOf(n)} ${w}${n === 1 ? "" : "s"}`;
const cap = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);
