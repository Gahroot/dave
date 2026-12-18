import type { ChannelServices } from "./services.ts";
import { listFacts, requireChannel } from "./store.ts";
import type { AskResponse, Fact, Line, SourceRef, Understanding } from "./types.ts";
import { understanding } from "./understanding.ts";

/**
 * Questions about one channel. Never writes. Short answer first, then detail and refs. The model is optional:
 * the deterministic answer comes straight from the understanding.
 */
const join = (lines: Line[], n = 4) => lines.slice(0, n).map((l) => `- ${l.text}${l.why ? ` (${l.why})` : ""}`).join("\n");
const words = (t: string) => t.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 3);

function refsFor(facts: Fact[], ids: string[]): SourceRef[] {
  const byId = new Map(facts.map((f) => [f.id, f]));
  const out: SourceRef[] = [];
  for (const id of ids) for (const r of byId.get(id)?.refs ?? []) if (!out.some((x) => x.kind === r.kind && x.ref === r.ref && x.locator === r.locator)) out.push(r);
  return out.slice(0, 12);
}

/** Deterministic answers for the questions the owner asks most. */
export function answerFromUnderstanding(u: Understanding, facts: Fact[], question: string): Omit<AskResponse, "interpreted"> {
  const q = question.toLowerCase();
  const uncertainties = u.uncertainties.slice(0, 5).map((x) => x.text);
  const lineRefs = (lines: Line[]) => refsFor(facts, lines.flatMap((l) => l.refs));
  if (/catch me up|20 seconds|where (are|do) (we|things)|status|summar/.test(q)) {
    const lines = [...u.needsMe, ...u.waitingOn, ...u.risks];
    return { short: u.headline, detail: lines.length ? join(lines, 6) : null, refs: lineRefs(lines), uncertainties };
  }
  if (/forget|can wait|leave alone|ignore|safely/.test(q)) {
    return { short: u.canWait.length ? `${u.canWait.length} thing${u.canWait.length === 1 ? "" : "s"} can wait.` : "Nothing is parked; everything current may matter.", detail: u.canWait.length ? join(u.canWait, 8) : null, refs: lineRefs(u.canWait), uncertainties };
  }
  if (/told you|isn'?t in the (contract|scope)|not in the (contract|scope)|only i know|my account/.test(q)) {
    const mine = facts.filter((f) => f.basis === "owner" && !f.refs.some((r) => r.kind === "document"));
    const lines = mine.map((f) => ({ text: f.text, refs: [f.id], why: f.private ? "Your private note" : "Your account" }));
    return { short: mine.length ? `${mine.length} thing${mine.length === 1 ? "" : "s"} rest only on what you told me.` : "Everything I hold is backed by a document or other source.", detail: lines.length ? join(lines, 10) : null, refs: lineRefs(lines), uncertainties };
  }
  if (/(phase|it|this).*(done|finished|complete)|sign.?off|accept/.test(q)) {
    const views = u.phases.filter((p) => p.acceptance);
    const named = views.find((p) => q.includes(p.phase.name.toLowerCase())) ?? views[0];
    const a = named?.acceptance;
    if (!a || a.agreed === 0) return { short: "I can't say: no agreed outcomes are recorded for that phase yet.", detail: u.provisionalWhy, refs: [], uncertainties };
    const done = a.verified === a.agreed && a.failing === 0;
    return {
      short: done ? `The evidence supports it: ${a.summary}` : `Not yet. ${a.summary}`,
      detail: [a.qualifier, u.needsMe.length ? join(u.needsMe, 3) : null].filter(Boolean).join("\n") || null, refs: lineRefs(u.needsMe), uncertainties,
    };
  }
  if (/\bwhy\b|show me|how do you know|evidence|based on/.test(q)) {
    const topic = new Set(words(q.replace(/why|think|that|show|evidence/g, " ")));
    const hits = facts.filter((f) => topic.size && words(f.text).some((w) => topic.has(w)));
    const lines = hits.length ? hits.map((f) => ({ text: f.text, refs: [f.id], why: f.refs[0]?.label ?? f.basis })) : [u.objective, ...u.needsMe, ...u.waitingOn].filter((l): l is Line => !!l);
    return { short: lines.length ? "Here is what that rests on." : "I have nothing recorded behind that yet.", detail: lines.length ? join(lines, 8) : null, refs: lineRefs(lines), uncertainties };
  }
  const topic = new Set(words(q));
  const hits = facts.filter((f) => words(f.text).some((w) => topic.has(w)));
  return hits.length
    ? { short: hits[0]?.text ?? "", detail: hits.length > 1 ? join(hits.slice(1).map((f) => ({ text: f.text, refs: [f.id], why: f.refs[0]?.label ?? null })), 6) : null, refs: refsFor(facts, hits.map((f) => f.id)), uncertainties }
    : { short: u.headline, detail: null, refs: [], uncertainties };
}

function validate(v: unknown): { short: string; detail: string | null; factIds: string[]; uncertainties: string[] } | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  if (typeof o.short !== "string" || !o.short.trim() || o.short.length > 600) return null;
  const list = (x: unknown) => (Array.isArray(x) ? x.filter((s): s is string => typeof s === "string" && s.length <= 300).slice(0, 12) : []);
  return { short: o.short.trim(), detail: typeof o.detail === "string" && o.detail.trim() ? o.detail.trim().slice(0, 3000) : null, factIds: list(o.factIds), uncertainties: list(o.uncertainties) };
}

export async function ask(services: ChannelServices, channelId: string, question: string, opts: { includePrivate?: boolean } = {}): Promise<AskResponse> {
  const channel = requireChannel(services.db, channelId);
  const includePrivate = opts.includePrivate !== false;
  const u = understanding(services, channel, { persist: false, includePrivate });
  const facts = listFacts(services.db, channelId).filter((f) => includePrivate || !f.private);
  const fallback = answerFromUnderstanding(u, facts, question);
  if (!services.model.available()) return { ...fallback, interpreted: false };
  const res = await services.model.json({
    operation: "channel-ask", timeoutMs: 60_000, maxOutputBytes: 12_000,
    system: `You answer the owner's question about one engagement ("${channel.name}") from DAVE's recorded understanding only. Never invent. Distinguish the owner's account, documents, meetings and inference. Hypotheticals change nothing. Return JSON only: {"short":"one or two sentences, the answer first","detail":"short supporting detail or null","factIds":["cf-... behind the answer"],"uncertainties":["what is unknown and would change the answer"]}`,
    user: [`Today: ${services.now().toISOString().slice(0, 10)}`, `Understanding: ${JSON.stringify({ headline: u.headline, objective: u.objective?.text, homeRun: u.homeRun?.text, needsMe: u.needsMe.map((l) => l.text), waitingOn: u.waitingOn.map((l) => l.text), canWait: u.canWait.map((l) => l.text), risks: u.risks.map((l) => l.text), acceptance: u.phases.map((p) => p.acceptance?.summary ?? null), provisional: u.provisionalWhy, coverage: u.coverage.notes })}`,
      "Facts:", ...facts.slice(-120).map((f) => `${f.id} [${f.kind}, ${f.basis}${f.party ? `, ${f.party}` : ""}${f.dueAt ? `, due ${f.dueAt.slice(0, 10)}` : ""}] ${f.text.slice(0, 300)} (${f.refs[0]?.label ?? ""})`),
      "", `Question: ${question}`].join("\n"),
  }, validate);
  if (!res.ok) return { ...fallback, interpreted: false };
  const known = new Set(facts.map((f) => f.id));
  return { short: res.value.short, detail: res.value.detail, refs: refsFor(facts, res.value.factIds.filter((id) => known.has(id))), uncertainties: res.value.uncertainties.length ? res.value.uncertainties : fallback.uncertainties, interpreted: true };
}
