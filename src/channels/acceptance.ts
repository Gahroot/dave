import type { Db } from "../db/index.ts";
import { logChange } from "./changes.ts";
import { newId, subjectKey } from "./ids.ts";
import type { ChannelServices } from "./services.ts";
import {
  COUNTED_BASES, isId, type AcceptanceCount, type AcceptanceView, type Decision, type DecisionKind, type Evidence, type EvidenceKind,
  type EvidenceResult, type Line, type Outcome, type OutcomeBasis, type Phase, type SourceRef, type Verification,
} from "./types.ts";
import {
  body, boolOrNull, checkPhase, decisionFromRow, dependenciesInput, evidenceFromRow, isoDate, numberWord, oneOf, outcomeFromRow, outcomeName,
  phasesOf, refsInput, requireChannel, text, tx, WorkError, intOrNull, type Row,
} from "./work-rows.ts";

/**
 * Acceptance by phase (PRD §6–7). Outcomes are the agreed definition of success; verification is DERIVED on read from
 * evidence and never stored; client decisions are a separate count. Rules:
 * - Only COUNTED_BASES (agreed, owner_account, internal) enter the denominator; everything else is listed as `outside`.
 * - Per outcome, the latest applicable evidence decides (pass/fail/partial/missing; `info` never decides). At the same
 *   observation time a failure beats a partial beats a pass. So a current failure beats older passes, and a newer pass
 *   resolves an older failure.
 * - Evidence never verifies when `appliesToAgreed` is false (wrong version, sample or environment), or when it cites a
 *   source this channel marks comparison/historical/obsolete/disputed or has removed. verificationWhy says so.
 * - No applicable evidence = unverified (not "unfinished").
 * - A missing referenced schedule (channel_sources state 'missing') qualifies every count in the channel.
 * - Nothing here closes a phase.
 */
export const BASES: readonly OutcomeBasis[] = ["agreed", "proposed", "inferred", "disputed", "replaced", "excluded", "owner_account", "internal"];
export const EVIDENCE_KINDS: readonly EvidenceKind[] = ["test", "demo", "sample", "receipt", "signoff", "code", "document", "meeting", "owner_report"];
export const EVIDENCE_RESULTS: readonly EvidenceResult[] = ["pass", "fail", "partial", "missing", "info"];
export const DECISION_KINDS: readonly DecisionKind[] = ["accepted", "accepted_with_exception", "rejected", "deferred", "waived", "scope_change_approved"];
/** Source roles whose material never counts as current proof. */
export const NON_PROVING_ROLES = new Set(["comparison", "historical", "obsolete", "disputed"]);

export type SourceInfo = { role: string; removed: boolean; label: string };
export type Snapshot = { outcomes: ReturnType<typeof outcomeFromRow>[]; evidence: Evidence[]; decisions: Decision[]; sources: Map<string, SourceInfo>; missing: string[]; phases: Phase[] };

export function acceptanceSnapshot(db: Db, channelId: string): Snapshot {
  const outcomes = (db.prepare("SELECT * FROM channel_outcomes WHERE channel_id = ? AND status = 'current' ORDER BY position, created_at, rowid").all(channelId) as Row[]).map(outcomeFromRow);
  const evidence = (db.prepare("SELECT * FROM channel_evidence WHERE channel_id = ? AND superseded_at IS NULL ORDER BY observed_at, created_at, rowid").all(channelId) as Row[]).map(evidenceFromRow);
  const decisions = (db.prepare("SELECT * FROM channel_decisions WHERE channel_id = ? AND undone_at IS NULL ORDER BY at, created_at, rowid").all(channelId) as Row[]).map(decisionFromRow);
  const sources = new Map<string, SourceInfo>();
  const missing: string[] = [];
  for (const s of db.prepare("SELECT kind, ref, role, label, state, removed_at FROM channel_sources WHERE channel_id = ?").all(channelId) as Row[]) {
    sources.set(`${String(s.kind)}:${String(s.ref)}`, { role: String(s.role), removed: s.removed_at !== null, label: String(s.label) });
    if (s.state === "missing" && s.removed_at === null) missing.push(String(s.label));
  }
  return { outcomes, evidence, decisions, sources, missing, phases: phasesOf(db, channelId) };
}

// ---------- Money gaps ("$48.00 short") ----------
const MONEY = /([$€£])\s?(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?/g;
const toCents = (whole: string, frac: string | undefined) => Number(whole.replace(/,/g, "")) * 100 + Number((frac ?? "0").padEnd(2, "0"));
export function formatMoney(cents: number, symbol = "$"): string {
  const abs = Math.abs(cents);
  const whole = Math.floor(abs / 100).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${cents < 0 ? "-" : ""}${symbol}${whole}.${String(abs % 100).padStart(2, "0")}`;
}
/** "Expected $84,210.00 … $84,162.00" → "$48.00 short (expected $84,210.00, observed $84,162.00)". Integer cents only. */
export function moneyGap(summary: string): string | null {
  const matches = [...summary.matchAll(MONEY)];
  if (matches.length < 2) return null;
  const [a, b] = matches as [RegExpMatchArray, RegExpMatchArray];
  if (a[1] !== b[1] || !/expect|approved|agreed|should/i.test(summary.slice(0, a.index ?? 0))) return null;
  const expected = toCents(a[2]!, a[3]); const observed = toCents(b[2]!, b[3]);
  if (expected === observed) return null;
  const diff = formatMoney(Math.abs(expected - observed), a[1]);
  return `${diff} ${observed < expected ? "short" : "over"} (expected ${formatMoney(expected, a[1])}, observed ${formatMoney(observed, a[1])})`;
}

// ---------- Verification ----------
const RANK: Record<string, number> = { fail: 0, partial: 1, missing: 2, pass: 3 };
const dateOf = (iso: string) => iso.slice(0, 10);
function where(e: Evidence): string {
  const parts = [e.version, e.environment].filter(Boolean);
  return `${dateOf(e.observedAt)}${parts.length ? `, ${parts.join(" ")}` : ""}`;
}
/** Why a piece of evidence cannot prove the agreed outcome, or null when it can. */
export function evidenceProblem(e: Evidence, sources: Map<string, SourceInfo>): string | null {
  if (e.appliesToAgreed === false) {
    const on = [e.version, e.environment].filter(Boolean).join(" ");
    return `${on ? `it was observed on ${on}` : "it was not observed under the agreed conditions"}${e.mismatchWhy ? ` (${e.mismatchWhy})` : ", not the agreed version, sample or environment"}`;
  }
  for (const r of e.refs) {
    const kind = r.kind === "document" ? "document" : r.kind === "meeting" ? "meeting" : r.kind === "project" ? "project" : null;
    if (!kind || !r.ref) continue;
    const s = sources.get(`${kind}:${r.ref}`);
    if (!s) continue;
    if (s.removed) return `its source (${s.label}) was removed from this channel`;
    if (NON_PROVING_ROLES.has(s.role)) return `it comes from ${s.label}, which this channel treats as ${s.role} material`;
  }
  return null;
}

export function deriveVerification(evidence: Evidence[], sources: Map<string, SourceInfo>): { verification: Verification; why: string; decisive: Evidence | null } {
  const relevant = evidence.filter((e) => e.result !== "info");
  const applicable: Evidence[] = []; const excluded: string[] = [];
  for (const e of relevant) {
    const problem = evidenceProblem(e, sources);
    if (problem) excluded.push(`A ${e.result === "pass" ? "passing" : e.result === "fail" ? "failing" : e.result} ${e.kind} (${dateOf(e.observedAt)}) does not count: ${problem}.`);
    else applicable.push(e);
  }
  const tail = excluded.length ? ` ${excluded.join(" ")}` : "";
  if (!applicable.length) {
    return { verification: "unverified", decisive: null, why: relevant.length ? `Not verified: no applicable evidence.${tail}` : "No evidence yet. Unverified does not mean unfinished." };
  }
  const sorted = [...applicable].sort((x, y) => (y.observedAt.localeCompare(x.observedAt)) || (RANK[x.result]! - RANK[y.result]!) || y.createdAt.localeCompare(x.createdAt));
  const top = sorted[0]!;
  const older = sorted.slice(1);
  if (top.result === "fail") {
    const gap = moneyGap(top.summary);
    const olderPass = older.some((e) => e.result === "pass") || excluded.some((x) => x.startsWith("A passing"));
    return { verification: "failing", decisive: top, why: `Failing (${where(top)}): ${gap ? `${gap}. ` : ""}${top.summary}${olderPass ? " Older or non-applicable passing evidence does not settle this discrepancy." : ""}${tail}`.trim() };
  }
  if (top.result === "partial") return { verification: "partial", decisive: top, why: `Partly shown (${where(top)}): ${top.summary}${tail}` };
  if (top.result === "missing") return { verification: "unverified", decisive: top, why: `Evidence missing (${where(top)}): ${top.summary}${tail}` };
  const resolved = older.some((e) => e.result === "fail");
  return { verification: "verified", decisive: top, why: `Verified (${where(top)}): ${top.summary}${resolved ? " This supersedes the earlier failure." : ""}${tail}` };
}

function latestDecisions(s: Snapshot): { byOutcome: Map<string, Decision>; byPhase: Map<string, Decision> } {
  const byOutcome = new Map<string, Decision>(); const byPhase = new Map<string, Decision>();
  for (const d of s.decisions) { // ordered by at, created_at: later ones win
    if (d.outcomeId) byOutcome.set(d.outcomeId, d);
    else if (d.phaseId) byPhase.set(d.phaseId, d);
  }
  return { byOutcome, byPhase };
}

function decorate(s: Snapshot): Outcome[] {
  const { byOutcome, byPhase } = latestDecisions(s);
  return s.outcomes.map((o) => {
    const v = deriveVerification(s.evidence.filter((e) => e.outcomeId === o.id), s.sources);
    const own = byOutcome.get(o.id) ?? null;
    const phase = o.phaseId ? byPhase.get(o.phaseId) ?? null : null;
    const decision = own && phase ? (own.at >= phase.at ? own : phase) : own ?? phase;
    return { ...o, verification: v.verification, verificationWhy: v.why, decision };
  });
}

const ACCEPTED = new Set<DecisionKind>(["accepted", "accepted_with_exception"]);
function summarize(count: Omit<AcceptanceCount, "summary">, counted: Outcome[]): string {
  const parts: string[] = [];
  if (!count.agreed) parts.push("No agreed outcomes recorded yet.");
  else {
    parts.push(`${numberWord(count.verified, true)} of ${numberWord(count.agreed)} agreed outcome${count.agreed === 1 ? "" : "s"} verified.`);
    const failing = counted.filter((o) => o.verification === "failing");
    if (failing.length === 1) parts.push(`${outcomeName(failing[0]!)} is failing.`);
    else if (failing.length > 1) parts.push(`${numberWord(failing.length, true)} are failing.`);
    const rejected = counted.filter((o) => o.decision?.kind === "rejected").length;
    if (!count.accepted && !count.deferred && !rejected) parts.push("Client sign-off pending.");
    else if (count.accepted === count.agreed) parts.push(`Client accepted all ${numberWord(count.agreed)}.`);
    else {
      const bits = [`Client accepted ${numberWord(count.accepted)}`];
      if (count.deferred) bits.push(`deferred ${numberWord(count.deferred)}`);
      if (rejected) bits.push(`rejected ${numberWord(rejected)}`);
      parts.push(`${bits.join(", ")}. The phase stays open.`);
    }
  }
  return parts.join(" ");
}

function decisionText(d: Decision): string {
  const who = d.by ? ` by ${d.by}` : "";
  const basis = d.basis === "owner_account" ? " (your account)" : "";
  const label: Record<DecisionKind, string> = {
    accepted: "accepted", accepted_with_exception: "accepted with an exception", rejected: "rejected", deferred: "deferred",
    waived: "waived", scope_change_approved: "scope change approved",
  };
  return `${label[d.kind]}${who} on ${dateOf(d.at)}${basis}${d.conditions ? `: ${d.conditions}` : ""}`;
}

function view(channelId: string, phase: Phase | null, all: Outcome[], s: Snapshot): AcceptanceView {
  const mine = all.filter((o) => (phase ? o.phaseId === phase.id : o.phaseId === null));
  const counted = mine.filter((o) => COUNTED_BASES.includes(o.basis));
  const outside = mine.filter((o) => !COUNTED_BASES.includes(o.basis));
  const verified = counted.filter((o) => o.verification === "verified").length;
  const failing = counted.filter((o) => o.verification === "failing").length;
  const base = {
    phaseId: phase?.id ?? "", phaseName: phase?.name ?? "No phase", agreed: counted.length, verified, failing,
    unverified: counted.length - verified - failing,
    accepted: counted.filter((o) => o.decision && ACCEPTED.has(o.decision.kind)).length,
    deferred: counted.filter((o) => o.decision?.kind === "deferred").length,
    qualifier: s.missing.length ? `${s.missing.join(" and ")} ${s.missing.length === 1 ? "is" : "are"} missing, so the count may be incomplete.` : null,
  };
  const count: AcceptanceCount = { ...base, summary: summarize(base, counted) };
  const exceptions: Line[] = []; const path: Line[] = [];
  for (const o of counted) {
    const name = outcomeName(o);
    const ev = s.evidence.filter((e) => e.outcomeId === o.id).map((e) => e.id);
    if (o.verification === "failing") {
      exceptions.push({ text: `${name}: ${o.verificationWhy}`, refs: [o.id, ...ev], party: "me", consequence: "Blocks a clean acceptance recommendation." });
      path.push({ text: `Resolve ${name} and show it again on the agreed version and sample.`, refs: [o.id], party: "me" });
    } else if (o.verification !== "verified") {
      if (o.verification === "partial" || /does not count/.test(o.verificationWhy)) exceptions.push({ text: `${name}: ${o.verificationWhy}`, refs: [o.id, ...ev], party: "me" });
      const demo = o.demonstration ? `${o.demonstration}${o.demonstrationSuggested ? " (suggested check)" : ""}` : "a dated demonstration on the agreed version";
      path.push({ text: `Show evidence for ${name}: ${demo}.`, refs: [o.id], party: "me", why: "Missing evidence means unverified, not unfinished." });
    }
    if (o.verification !== "verified") {
      for (const d of o.dependencies.filter((x) => x.party !== "me")) {
        exceptions.push({ text: `${name} waits on ${d.party === "client" ? "the client" : d.party === "third_party" ? "a third party" : "someone not yet known"}: ${d.text}`, refs: [o.id], party: d.party });
      }
    }
    if (o.decision && o.decision.kind !== "accepted") {
      exceptions.push({ text: `${name} ${decisionText(o.decision)}.${o.decision.kind === "deferred" ? " It stays open in this phase." : ""}`, refs: [o.id, o.decision.id], party: "client" });
    }
  }
  const undecided = counted.filter((o) => o.verification === "verified" && !o.decision);
  if (undecided.length) {
    const reviewers = [...new Set(undecided.map((o) => o.reviewer).filter((r): r is string => !!r))];
    path.push({ text: `Ask ${reviewers.length ? reviewers.join(" / ") : "the client"} to review ${undecided.map(outcomeName).join(", ")}.`, refs: undecided.map((o) => o.id), party: "me" });
  }
  for (const o of counted.filter((x) => x.decision?.kind === "deferred")) path.push({ text: `Agree when the deferred ${outcomeName(o)} comes back for a decision.`, refs: [o.id], party: "me" });
  if (count.agreed && count.accepted === count.agreed) path.push({ text: "Every agreed outcome is accepted. Closing the phase is your decision; DAVE has not closed it.", refs: counted.map((o) => o.id), party: "me" });
  if (!count.agreed) path.push({ text: "Agree the outcomes for this phase: extract them from the signed scope or tell DAVE.", refs: [], party: "me" });
  if (count.qualifier) exceptions.push({ text: count.qualifier, refs: [], party: "unknown", consequence: "The agreed list may be incomplete until it is provided." });
  return { channelId, phase, outcomes: counted, outside, count, exceptions, path };
}

/** Every acceptance view for the channel: one per phase, plus a phase-less view when outcomes have no phase. */
export function acceptanceViews(db: Db, channelId: string): AcceptanceView[] {
  const s = acceptanceSnapshot(db, channelId);
  const all = decorate(s);
  const views = s.phases.map((p) => view(channelId, p, all, s));
  if (all.some((o) => o.phaseId === null) || !s.phases.length) views.push(view(channelId, null, all, s));
  return views;
}

/**
 * Acceptance counts per phase for one channel (verification and client acceptance kept separate).
 * Used by the portfolio card and the understanding. Only views with at least one outcome are returned.
 */
export function acceptanceCounts(db: Db, channelId: string): AcceptanceCount[] {
  return acceptanceViews(db, channelId).filter((v) => v.outcomes.length || v.outside.length).map((v) => v.count);
}

// ---------- Writes (each logged with an exact undo payload) ----------
const nowIso = (services: ChannelServices) => services.now().toISOString();
function getOutcome(db: Db, channelId: string, outcomeId: unknown): Row {
  if (!isId("outcome", outcomeId)) throw new WorkError(404, "Unknown outcome");
  const row = db.prepare("SELECT * FROM channel_outcomes WHERE id = ? AND channel_id = ?").get(outcomeId, channelId) as Row | undefined;
  if (!row) throw new WorkError(404, "Unknown outcome");
  return row;
}

export function createOutcome(services: ChannelServices, channelId: string, input: unknown): AcceptanceView[] {
  const { db } = services; requireChannel(db, channelId);
  const b = body(input);
  const phaseId = checkPhase(db, channelId, b.phaseId) ?? null;
  const promise = text(b.promise, "promise", 2000, true);
  const label = text(b.label, "label", 120) ?? null;
  const basis = oneOf(b.basis, BASES, "basis", true);
  const deps = dependenciesInput(b.dependencies) ?? [];
  const refs = refsInput(b.refs) ?? [{ kind: "owner", ref: null, locator: null, label: "You", at: nowIso(services), link: null } satisfies SourceRef];
  const key = subjectKey(phaseId ?? "", label ?? promise);
  if (db.prepare("SELECT id FROM channel_outcomes WHERE channel_id = ? AND subject_key = ? AND status = 'current'").get(channelId, key)) throw new WorkError(409, "That outcome already exists in this phase");
  const at = nowIso(services); const id = newId("outcome");
  tx(db, () => {
    const pos = (db.prepare("SELECT COALESCE(MAX(position), -1) + 1 AS p FROM channel_outcomes WHERE channel_id = ?").get(channelId) as { p: number }).p;
    db.prepare(`INSERT INTO channel_outcomes (id, channel_id, phase_id, subject_key, label, promise, basis, refs_json, demonstration, demonstration_suggested, dependencies_json, reviewer, review_window, position, status, locked, created_at, updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,0,?,?,?,?, 'current', 1, ?, ?)`)
      .run(id, channelId, phaseId, key, label, promise, basis, JSON.stringify(refs), text(b.demonstration, "demonstration", 2000) ?? null, JSON.stringify(deps),
        text(b.reviewer, "reviewer", 200) ?? null, text(b.reviewWindow, "reviewWindow", 200) ?? null, pos, at, at);
    logChange(db, { channelId, kind: "outcome", summary: `Added outcome ${outcomeName({ label, promise })} (${basis.replace("_", " ")})`, at, ops: [{ table: "channel_outcomes", id, before: null }] });
  });
  return acceptanceViews(db, channelId);
}

export function updateOutcome(services: ChannelServices, channelId: string, outcomeId: string, input: unknown): AcceptanceView[] {
  const { db } = services; requireChannel(db, channelId);
  const row = getOutcome(db, channelId, outcomeId);
  const b = body(input);
  const next: Record<string, string | number | null> = {};
  const phaseId = checkPhase(db, channelId, b.phaseId); if (phaseId !== undefined) next.phase_id = phaseId;
  const promise = text(b.promise, "promise", 2000); if (promise) next.promise = promise;
  const label = text(b.label, "label", 120); if (label !== undefined) next.label = label;
  const basis = oneOf(b.basis, BASES, "basis"); if (basis) next.basis = basis;
  const demo = text(b.demonstration, "demonstration", 2000); if (demo !== undefined) { next.demonstration = demo; next.demonstration_suggested = 0; }
  const deps = dependenciesInput(b.dependencies); if (deps) next.dependencies_json = JSON.stringify(deps);
  const reviewer = text(b.reviewer, "reviewer", 200); if (reviewer !== undefined) next.reviewer = reviewer;
  const window = text(b.reviewWindow, "reviewWindow", 200); if (window !== undefined) next.review_window = window;
  const status = oneOf(b.status, ["current", "superseded", "removed"] as const, "status"); if (status) next.status = status;
  const position = intOrNull(b.position, "position", 0, 100_000); if (position !== undefined && position !== null) next.position = position;
  const changed = Object.entries(next).filter(([c, v]) => row[c] !== v);
  if (!changed.length && row.locked === 1) return acceptanceViews(db, channelId);
  if (status === "current" && row.status !== "current" && db.prepare("SELECT id FROM channel_outcomes WHERE channel_id = ? AND subject_key = ? AND status = 'current' AND id != ?").get(channelId, String(row.subject_key), outcomeId)) {
    throw new WorkError(409, "Another current outcome already covers this");
  }
  const at = nowIso(services);
  const cols = [...changed.map(([c]) => c), "locked", "updated_at"];
  const before = Object.fromEntries(cols.map((c) => [c, row[c] as string | number | null]));
  const values = [...changed.map(([, v]) => v), 1, at];
  tx(db, () => {
    db.prepare(`UPDATE channel_outcomes SET ${cols.map((c) => `${c} = ?`).join(", ")} WHERE id = ?`).run(...values, outcomeId);
    const name = outcomeName({ label: (next.label as string | null | undefined) ?? (row.label as string | null), promise: String(next.promise ?? row.promise) });
    logChange(db, { channelId, kind: "outcome", summary: status === "removed" ? `Removed outcome ${name}` : `Corrected outcome ${name}`, at, ops: [{ table: "channel_outcomes", id: outcomeId, before }] });
  });
  return acceptanceViews(db, channelId);
}

export function addEvidence(services: ChannelServices, channelId: string, input: unknown): AcceptanceView[] {
  const { db } = services; requireChannel(db, channelId);
  const b = body(input);
  const outcomeId = b.outcomeId === undefined || b.outcomeId === null ? null : String(getOutcome(db, channelId, b.outcomeId).id);
  const kind = oneOf(b.kind, EVIDENCE_KINDS, "kind", true);
  const summary = text(b.summary, "summary", 2000, true);
  const result = oneOf(b.result, EVIDENCE_RESULTS, "result", true);
  const at = nowIso(services);
  const observedAt = isoDate(b.observedAt, "observedAt") ?? at;
  const applies = boolOrNull(b.appliesToAgreed, "appliesToAgreed") ?? null;
  const refs = refsInput(b.refs) ?? [];
  const id = newId("evidence");
  tx(db, () => {
    db.prepare(`INSERT INTO channel_evidence (id, channel_id, outcome_id, kind, summary, result, observed_at, version, environment, applies_to_agreed, mismatch_why, refs_json, dedupe_key, created_at, superseded_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,NULL,?,NULL)`)
      .run(id, channelId, outcomeId, kind, summary, result, observedAt, text(b.version, "version", 200) ?? null, text(b.environment, "environment", 200) ?? null,
        applies === null ? null : applies ? 1 : 0, text(b.mismatchWhy, "mismatchWhy", 1000) ?? null, JSON.stringify(refs), at);
    logChange(db, { channelId, kind: "evidence", summary: `Recorded ${result} ${kind}: ${summary}`, at, ops: [{ table: "channel_evidence", id, before: null }] });
  });
  return acceptanceViews(db, channelId);
}

export function supersedeEvidence(services: ChannelServices, channelId: string, evidenceId: string): AcceptanceView[] {
  const { db } = services; requireChannel(db, channelId);
  if (!isId("evidence", evidenceId)) throw new WorkError(404, "Unknown evidence");
  const row = db.prepare("SELECT * FROM channel_evidence WHERE id = ? AND channel_id = ?").get(evidenceId, channelId) as Row | undefined;
  if (!row) throw new WorkError(404, "Unknown evidence");
  if (row.superseded_at !== null) throw new WorkError(409, "Already superseded");
  const at = nowIso(services);
  tx(db, () => {
    db.prepare("UPDATE channel_evidence SET superseded_at = ? WHERE id = ?").run(at, evidenceId);
    logChange(db, { channelId, kind: "evidence", summary: `Set aside evidence: ${String(row.summary)}`, at, ops: [{ table: "channel_evidence", id: evidenceId, before: { superseded_at: null } }] });
  });
  return acceptanceViews(db, channelId);
}

export function addDecision(services: ChannelServices, channelId: string, input: unknown): AcceptanceView[] {
  const { db } = services; requireChannel(db, channelId);
  const b = body(input);
  const outcome = b.outcomeId === undefined || b.outcomeId === null ? null : getOutcome(db, channelId, b.outcomeId);
  const phaseId = checkPhase(db, channelId, b.phaseId) ?? (outcome ? (outcome.phase_id as string | null) : null);
  if (!outcome && !phaseId) throw new WorkError(400, "Name the outcome or phase the decision is about");
  const kind = oneOf(b.kind, DECISION_KINDS, "kind", true);
  const basis = oneOf(b.basis, ["documented", "owner_account"] as const, "basis", true);
  const at = nowIso(services);
  const id = newId("decision");
  const refs = refsInput(b.refs) ?? [];
  tx(db, () => {
    db.prepare(`INSERT INTO channel_decisions (id, channel_id, outcome_id, phase_id, kind, by_whom, at, conditions, basis, refs_json, created_at, undone_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,NULL)`)
      .run(id, channelId, outcome ? String(outcome.id) : null, phaseId, kind, text(b.by, "by", 200) ?? null, isoDate(b.at, "at") ?? at,
        text(b.conditions, "conditions", 2000) ?? null, basis, JSON.stringify(refs), at);
    const what = outcome ? outcomeName({ label: outcome.label as string | null, promise: String(outcome.promise) }) : "the phase";
    logChange(db, { channelId, kind: "decision", summary: `Client decision recorded: ${what} ${kind.replace(/_/g, " ")}${basis === "owner_account" ? " (your account)" : ""}`, at, ops: [{ table: "channel_decisions", id, before: null }] });
  });
  return acceptanceViews(db, channelId);
}

export function undoDecision(services: ChannelServices, channelId: string, decisionId: string): AcceptanceView[] {
  const { db } = services; requireChannel(db, channelId);
  if (!isId("decision", decisionId)) throw new WorkError(404, "Unknown decision");
  const row = db.prepare("SELECT * FROM channel_decisions WHERE id = ? AND channel_id = ?").get(decisionId, channelId) as Row | undefined;
  if (!row) throw new WorkError(404, "Unknown decision");
  if (row.undone_at !== null) throw new WorkError(409, "Already undone");
  const at = nowIso(services);
  tx(db, () => {
    db.prepare("UPDATE channel_decisions SET undone_at = ? WHERE id = ?").run(at, decisionId);
    logChange(db, { channelId, kind: "decision", summary: `Withdrew the recorded ${String(row.kind).replace(/_/g, " ")} decision`, at, ops: [{ table: "channel_decisions", id: decisionId, before: { undone_at: null } }] });
  });
  return acceptanceViews(db, channelId);
}
