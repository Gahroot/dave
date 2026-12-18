import { createHash } from "node:crypto";
import { acceptanceCounts } from "./acceptance.ts";
import type { ChannelServices } from "./services.ts";
import { coverageSummary, removedOnly } from "./sources.ts";
import { dayLabel, listFacts, listPhases, listReminders, listSources, type Row } from "./store.ts";
import type { AcceptanceCount, Channel, Fact, Line, Party, PhaseView, Understanding } from "./types.ts";

/**
 * The understanding is assembled deterministically from facts, phases, acceptance counts, reminders and coverage.
 * No model is needed. Versioned by a hash of what it says: unchanged inputs give the same version.
 */
const DAY_MS = 86_400_000;
const BASIS_WHY: Record<Fact["basis"], string> = {
  owner: "Your account", document: "From a document", meeting: "From a meeting", code: "From the code", inference: "DAVE's inference", open_question: "Open question",
};
export const PARTY_NAME: Record<Party, string> = { me: "you", client: "the client", third_party: "a third party", unknown: "someone not yet named" };
const sentence = (t: string): string => { const s = t.trim(); return !s ? s : /[.!?…]$/.test(s) ? s : `${s}.`; };

function why(f: Fact): string {
  const label = f.refs.find((r) => r.kind !== "owner")?.label;
  return f.basis === "owner" || !label ? BASIS_WHY[f.basis] : `${BASIS_WHY[f.basis]}: ${label}`;
}
const line = (f: Fact, extra: Partial<Line> = {}): Line => ({ text: f.text, refs: [f.id], party: f.party, why: why(f), consequence: null, ...extra });

export type Inputs = { facts: Fact[]; all: Fact[]; counts: AcceptanceCount[] };
export function understandingInputs(services: ChannelServices, channelId: string): Inputs {
  const sources = listSources(services.db, channelId);
  const gone = removedOnly(services, sources);
  const all = listFacts(services.db, channelId, true);
  let counts: AcceptanceCount[] = [];
  try { counts = acceptanceCounts(services.db, channelId); } catch { counts = []; }
  return { all, facts: all.filter((f) => f.status === "current" && !gone(f)), counts };
}

/** `includePrivate: false` leaves out private facts (voice previews, cross-channel briefings) and is never persisted. */
export function understanding(services: ChannelServices, channel: Channel, opts: { persist: boolean; includePrivate?: boolean }): Understanding {
  const { db } = services;
  const now = services.now();
  const soon = (iso: string | null, days: number) => !!iso && Date.parse(iso) <= now.getTime() + days * DAY_MS;
  const phases = listPhases(db, channel.id);
  const sources = listSources(db, channel.id);
  const inputs = understandingInputs(services, channel.id);
  const open = (f: Fact) => opts.includePrivate !== false || !f.private;
  const facts = inputs.facts.filter(open), all = inputs.all.filter(open), counts = inputs.counts;
  const reminders = listReminders(db, channel.id).filter((r) => r.state === "active");
  const coverage = coverageSummary(services, sources, facts);
  const of = (...kinds: Fact["kind"][]) => facts.filter((f) => kinds.includes(f.kind));
  const pick = (kind: Fact["kind"]) => of(kind).sort((a, b) => Number(b.locked) - Number(a.locked) || Number(b.basis === "owner") - Number(a.basis === "owner") || b.updatedAt.localeCompare(a.updatedAt))[0] ?? null;

  // Quiet rules suppress routine mentions; the exception ("unless Thursday is at risk") stays visible when near.
  const quietRules = reminders.filter((r) => r.kind === "quiet" && r.factId && !(r.dueAt && Date.parse(r.dueAt) < now.getTime()));
  const quietOf = new Map(quietRules.map((r) => [r.factId ?? "", r]));
  const exception = (f: Fact) => { const q = quietOf.get(f.id); return !!q?.unlessText && soon(f.dueAt, 2); };
  const suppressed = (f: Fact) => quietOf.has(f.id) && !exception(f);

  const needsMe: Line[] = [];
  for (const f of of("question").filter((f) => (f.party === "me" || f.party === null) && !suppressed(f))) needsMe.push(line(f, { why: "Only you can answer this." }));
  for (const f of of("commitment", "dependency", "date", "responsibility", "decision").filter((f) => f.party === "me" && soon(f.dueAt, 7) && !suppressed(f))) {
    const q = quietOf.get(f.id);
    needsMe.push(line(f, { why: q ? `Exception to "${q.text}": ${q.unlessText}` : `Due ${dayLabel(f.dueAt ?? "")}`, consequence: "Waiting past this date affects the plan." }));
  }
  for (const r of reminders.filter((r) => r.kind === "remind" && (!r.dueAt || soon(r.dueAt, 1)))) needsMe.push({ text: r.text, refs: [r.id], party: "me", why: "You asked to be reminded.", consequence: null });
  for (const c of counts.filter((c) => c.failing > 0)) needsMe.push({ text: `${c.phaseName}: ${c.failing} agreed outcome${c.failing === 1 ? " is" : "s are"} failing.`, refs: [c.phaseId], party: "me", why: c.summary, consequence: "Sign-off cannot proceed until this is resolved or agreed." });

  const waitingOn = of("dependency", "commitment", "date", "responsibility").filter((f) => (f.party === "client" || f.party === "third_party") && !suppressed(f))
    .map((f) => line(f, { why: `Waiting on ${PARTY_NAME[f.party ?? "unknown"]}${f.dueAt ? `, due ${dayLabel(f.dueAt)}` : ""}` }));
  const canWait: Line[] = [
    ...facts.filter((f) => quietOf.has(f.id) && suppressed(f)).map((f) => { const q = quietOf.get(f.id); return line(f, { why: `Quiet${q?.untilText ? ` until ${q.untilText}` : ""}`, consequence: q?.unlessText ? `Unless ${q.unlessText}` : null }); }),
    ...all.filter((f) => f.status === "future_phase").map((f) => line(f, { why: "Kept for a future phase." })),
    ...of("idea").filter((f) => !suppressed(f)).map((f) => line(f, { why: "An idea, not a commitment." })),
    ...of("commitment", "dependency", "date").filter((f) => f.party === "me" && f.dueAt && !soon(f.dueAt, 7) && !suppressed(f)).map((f) => line(f, { why: `Not due until ${dayLabel(f.dueAt ?? "")}` })),
  ].slice(0, 12);
  const uncertainties: Understanding["uncertainties"] = [
    ...of("question").filter((f) => f.party !== "me" && f.party !== null).map((f) => ({ ...line(f), wouldChange: null })),
    ...of("assumption").map((f) => ({ ...line(f, { why: "An assumption, not confirmed." }), wouldChange: null })),
    ...coverage.affected.map((a) => ({ text: sources.find((s) => s.id === a.sourceId)?.label ? `${sources.find((s) => s.id === a.sourceId)?.label} could not be fully read.` : "A source could not be read.", refs: [a.sourceId], wouldChange: a.conclusion })),
    ...counts.filter((c) => c.qualifier).map((c) => ({ text: c.qualifier ?? "", refs: [c.phaseId], wouldChange: c.summary })),
  ].slice(0, 12);
  const risks = of("risk").map((f) => line(f));

  const openPhases = phases.filter((p) => p.status !== "closed");
  const firstOpen = openPhases[0]?.id ?? null;
  const phaseViews: PhaseView[] = openPhases.map((p) => ({
    phase: p,
    agreed: of("commitment").filter((f) => (f.phaseId ?? firstOpen) === p.id).map((f) => line(f)),
    proposed: of("idea").filter((f) => f.phaseId === p.id).map((f) => line(f, { why: "Proposed or an idea; not agreed." })),
    acceptance: counts.find((c) => c.phaseId === p.id) ?? null,
  }));

  const since = channel.lastViewedAt;
  const changed = since ? (db.prepare("SELECT id, summary FROM channel_changes WHERE channel_id = ? AND at > ? AND material = 1 AND undone_at IS NULL ORDER BY at DESC, rowid DESC LIMIT 10").all(channel.id, since) as Row[])
    .map((r) => ({ text: String(r.summary), refs: [String(r.id)] })) : [];

  const active = sources.filter((s) => !s.removedAt);
  const objectiveFact = pick("objective");
  const provisionalWhy = !active.length ? "Based only on what you told DAVE; no sources are selected yet."
    : coverage.reviewing > 0 ? `${coverage.reviewing} selected source${coverage.reviewing === 1 ? " is" : "s are"} not read yet.`
      : coverage.readable === 0 ? "DAVE could not read any selected source."
        : !objectiveFact ? "No objective is recorded yet." : null;

  const objective = objectiveFact ? line(objectiveFact) : null;
  const homeRunFact = pick("home_run");
  const position = counts.find((c) => c.agreed > 0);
  const gap = needsMe[0] ?? risks[0] ?? uncertainties[0] ?? null;
  const next = needsMe.length ? "The next move is yours." : waitingOn[0] ? `Waiting on ${PARTY_NAME[waitingOn[0].party ?? "unknown"]}: ${sentence(waitingOn[0].text)}` : "No action needed from you right now.";
  const headline = [objective ? sentence(objective.text) : "No objective recorded yet.", position ? sentence(position.summary) : null, gap && gap !== needsMe[0] ? `Main gap: ${sentence(gap.text)}` : needsMe[0] ? `Needs you: ${sentence(needsMe[0].text)}` : null, next,
    provisionalWhy && provisionalWhy !== "No objective is recorded yet." ? `Provisional: ${provisionalWhy}` : null].filter(Boolean).join(" ").slice(0, 700);

  const body = {
    channelId: channel.id, provisional: provisionalWhy !== null, provisionalWhy, headline, objective,
    homeRun: homeRunFact ? line(homeRunFact) : null,
    direction: [...of("direction"), ...of("preference")].map((f) => line(f, f.kind === "preference" ? { why: "Your standing preference" } : {})),
    nonGoals: of("non_goal").map((f) => line(f)), phases: phaseViews, changedSince: { since, lines: changed },
    needsMe, waitingOn, canWait, risks, uncertainties, quiet: needsMe.length === 0 && changed.length === 0, coverage,
  };
  // The basis: what it says plus every input behind it (facts, reminders, sources), so unchanged inputs keep the version.
  const basis = { body, facts: all.map((f) => [f.id, f.status, f.updatedAt]), reminders: reminders.map((r) => r.id), sources: sources.map((s) => [s.id, s.state, s.role, s.removedAt]) };
  const hash = createHash("sha256").update(JSON.stringify(basis)).digest("hex");
  const last = db.prepare("SELECT version, basis_hash, generated_at FROM channel_understanding WHERE channel_id = ? ORDER BY version DESC LIMIT 1").get(channel.id) as Row | undefined;
  if (last && last.basis_hash === hash) return { ...body, version: Number(last.version), generatedAt: String(last.generated_at) };
  const version = (last ? Number(last.version) : 0) + 1;
  const generatedAt = now.toISOString();
  const out: Understanding = { ...body, version, generatedAt };
  if (opts.persist && opts.includePrivate !== false) {
    db.prepare("INSERT INTO channel_understanding (channel_id, version, generated_at, basis_hash, body_json) VALUES (?,?,?,?,?)").run(channel.id, version, generatedAt, hash, JSON.stringify(out));
    db.prepare("DELETE FROM channel_understanding WHERE channel_id = ? AND version <= ?").run(channel.id, version - 50);
  }
  return out;
}
