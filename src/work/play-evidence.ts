/**
 * EZ Coder Play's delivery evidence, read through readOnlyFs from `~/.ezcoder/play/evidence/<objectiveId>.json`
 * (schema `play.evidence/v1`). DAVE never calls the Play service, never writes there and never starts anything: it
 * reads what Play exported, shows it, links it to the plan by `source.proposalId`, and can move linked items only to
 * `implementation_observed` and offer a "Looks done?" for the related promise. A completion (or even Play's operator
 * verification) never closes a promise in DAVE; the owner does.
 */
import path from "node:path";
import { readOnlyFs } from "../adapters/read-only-fs.ts";
import type { Db } from "../db/index.ts";
import { meetingStore } from "../meetings/store.ts";
import type { IntelItem } from "../intel/types.ts";
import { cleanText } from "./text.ts";
import { DAVE_ID } from "./types.ts";

export const PLAY_EVIDENCE_SCHEMA = "play.evidence/v1";
export const MAX_EVIDENCE_FILES = 200;
export const MAX_EVIDENCE_BYTES = 1024 * 1024;

export type PlayObjectiveState = "planning" | "awaiting_approval" | "authorized" | "running" | "blocked" | "paused" | "completed" | "failed" | "cancelled" | "interrupted" | "verified";
export const PLAY_OBJECTIVE_STATES: readonly PlayObjectiveState[] = ["planning", "awaiting_approval", "authorized", "running", "blocked", "paused", "completed", "failed", "cancelled", "interrupted", "verified"];
export type PlayJobState = "planned" | "queued" | "running" | "blocked" | "completed" | "failed" | "cancelled" | "interrupted";
const JOB_STATES: readonly PlayJobState[] = ["planned", "queued", "running", "blocked", "completed", "failed", "cancelled", "interrupted"];
export type CriterionStatus = "claimed_pass" | "claimed_fail" | "unknown";

export type PlayJobEvidence = {
  jobId: string;
  project: string;
  state: PlayJobState;
  worktree: string | null;
  branch: string | null;
  baseCommit: string | null;
  headCommit: string | null;
  commits: { sha: string; subject: string }[];
  changedFiles: string[];
  /** observed: the runner ran it and saw the exit code; otherwise the coder only reported it (claimed). */
  checks: { name: string; exitCode: number | null; observed: boolean }[];
  /** Always claims from the coder, never DAVE's verification. */
  criteria: { id: string; status: CriterionStatus; note: string }[];
  risks: string[];
  blockers: string[];
};

export type PlayEvidence = {
  objectiveId: string;
  proposalId: string | null;
  revision: string | null;
  state: PlayObjectiveState;
  updatedAt: string;
  jobs: PlayJobEvidence[];
  verifiedBy: { via: string; at: string } | null;
};

type Rec = Record<string, unknown>;
const rec = (v: unknown): Rec | null => (v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Rec) : null);
const str = (v: unknown, max: number): string | null => (typeof v === "string" && v.trim() ? cleanText(v, max) : null);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const PLAY_ID = /^p[a-z]_[A-Za-z0-9_-]{4,80}$/;
const SHA = /^[a-f0-9]{7,64}$/;
const iso = (v: unknown): string | null => (typeof v === "string" && Number.isFinite(Date.parse(v)) ? new Date(Date.parse(v)).toISOString() : null);
/** A path DAVE shows but never opens: absolute, no control characters, bounded. */
const pathText = (v: unknown): string | null => (typeof v === "string" && path.isAbsolute(v) && v.length <= 1024 && !/[\u0000-\u001f]/.test(v) ? v : null);

/** Strict, sanitized parse of one evidence file. null when it is not `play.evidence/v1`. */
export function parsePlayEvidence(raw: unknown): PlayEvidence | null {
  const r = rec(raw);
  if (!r || r.schema !== PLAY_EVIDENCE_SCHEMA || typeof r.objectiveId !== "string" || !PLAY_ID.test(r.objectiveId)) return null;
  const state = PLAY_OBJECTIVE_STATES.find((s) => s === r.state);
  const updatedAt = iso(r.updatedAt);
  if (!state || !updatedAt) return null;
  const source = rec(r.source);
  const proposalId = source?.system === "dave" && typeof source.proposalId === "string" && DAVE_ID.test(source.proposalId) ? source.proposalId : null;
  const revision = typeof source?.revision === "string" && DAVE_ID.test(source.revision) ? source.revision : null;
  const jobs = arr(r.jobs).slice(0, 24).flatMap((j): PlayJobEvidence[] => {
    const job = rec(j);
    const jobState = JOB_STATES.find((s) => s === job?.state);
    if (!job || typeof job.jobId !== "string" || !PLAY_ID.test(job.jobId) || !jobState) return [];
    const project = pathText(job.project);
    if (!project) return [];
    return [{
      jobId: job.jobId, project, state: jobState, worktree: pathText(job.worktree), branch: str(job.branch, 200),
      baseCommit: typeof job.baseCommit === "string" && SHA.test(job.baseCommit) ? job.baseCommit : null,
      headCommit: typeof job.headCommit === "string" && SHA.test(job.headCommit) ? job.headCommit : null,
      commits: arr(job.commits).slice(0, 50).flatMap((c) => { const x = rec(c); return x && typeof x.sha === "string" && SHA.test(x.sha) ? [{ sha: x.sha, subject: str(x.subject, 200) ?? "" }] : []; }),
      changedFiles: arr(job.changedFiles).slice(0, 200).flatMap((f) => (typeof f === "string" && f.length <= 512 && !/[\u0000-\u001f]/.test(f) ? [f] : [])),
      checks: arr(job.checks).slice(0, 30).flatMap((c) => {
        const x = rec(c);
        const name = str(x?.name, 200);
        if (!x || !name) return [];
        const exitCode = typeof x.exitCode === "number" && Number.isSafeInteger(x.exitCode) ? x.exitCode : null;
        return [{ name, exitCode, observed: x.observed === true }];
      }),
      criteria: arr(job.criteria).slice(0, 30).flatMap((c) => {
        const x = rec(c);
        if (!x || typeof x.id !== "string" || !/^ac\d{1,3}$/.test(x.id)) return [];
        const status: CriterionStatus = x.status === "claimed_pass" || x.status === "claimed_fail" ? x.status : "unknown";
        return [{ id: x.id, status, note: str(x.note, 400) ?? "" }];
      }),
      risks: arr(job.risks).slice(0, 20).flatMap((v) => { const t = str(v, 300); return t ? [t] : []; }),
      blockers: arr(job.blockers).slice(0, 20).flatMap((v) => { const t = str(v, 300); return t ? [t] : []; }),
    }];
  });
  const vb = rec(r.verifiedBy);
  const verifiedAt = iso(vb?.at);
  const verifiedBy = vb && verifiedAt && typeof vb.via === "string" && ["voice", "phone", "desktop"].includes(vb.via) ? { via: vb.via, at: verifiedAt } : null;
  return { objectiveId: r.objectiveId, proposalId, revision, state, updatedAt, jobs, verifiedBy };
}

export type PlayEvidenceFile = { file: string; size: number; mtimeMs: number; evidence: PlayEvidence };

/** Every readable evidence file (newest first, at most 200), through readOnlyFs. Bad or oversized files are skipped. */
export async function readPlayEvidence(dir: string): Promise<PlayEvidenceFile[]> {
  const names = (await readOnlyFs.readdir(dir)).filter((n) => /^[A-Za-z0-9_-]{1,100}\.json$/.test(n)).sort();
  const out: PlayEvidenceFile[] = [];
  for (const name of names) {
    const file = path.join(dir, name);
    try {
      const st = await readOnlyFs.stat(file);
      if (!st?.isFile() || st.size > MAX_EVIDENCE_BYTES) continue;
      const evidence = parsePlayEvidence(JSON.parse(await readOnlyFs.readText(file)));
      if (evidence && `${evidence.objectiveId}.json` === name) out.push({ file, size: st.size, mtimeMs: st.mtimeMs, evidence });
    } catch { /* unreadable or not JSON: skipped */ }
  }
  return out.sort((a, b) => b.evidence.updatedAt.localeCompare(a.evidence.updatedAt) || a.file.localeCompare(b.file)).slice(0, MAX_EVIDENCE_FILES);
}

/** Terminal states that become one work event each. Running work is shown, not recorded. */
export function workOutcomeOf(state: PlayObjectiveState): "completed" | "failed" | "aborted" | null {
  if (state === "completed" || state === "verified") return "completed";
  if (state === "failed") return "failed";
  if (state === "cancelled" || state === "interrupted") return "aborted";
  return null;
}

/** One line for the work event: what Play reports, labelled as a claim. */
export function evidenceSummary(e: PlayEvidence): string {
  const done = e.jobs.filter((j) => j.state === "completed").length;
  const commits = e.jobs.reduce((n, j) => n + j.commits.length, 0);
  const criteria = e.jobs.flatMap((j) => j.criteria);
  const pass = criteria.filter((c) => c.status === "claimed_pass").length;
  const observed = e.jobs.flatMap((j) => j.checks).filter((c) => c.observed);
  const parts = [
    `EZ Coder Play reports the objective ${e.state}${e.verifiedBy ? ` (verified by the operator via ${e.verifiedBy.via})` : ""}`,
    `${done} of ${e.jobs.length} job(s) completed`, `${commits} commit(s)`,
    criteria.length ? `${pass} of ${criteria.length} criteria claimed passing (not verified by DAVE)` : "no criteria reported",
    observed.length ? `${observed.filter((c) => c.exitCode === 0).length} of ${observed.length} observed check(s) passed` : "no observed checks",
  ];
  return cleanText(parts.join("; "), 1000);
}

/** Review lines for the owner: per job what was observed (commits, runner checks) and what is only claimed. */
export function evidenceLines(e: PlayEvidence): { lines: string[]; missing: string[] } {
  const lines: string[] = [];
  const missing: string[] = [];
  for (const j of e.jobs) {
    lines.push(`- ${path.basename(j.project)}: ${j.state}${j.branch ? ` on ${j.branch}` : ""}; ${j.commits.length} commit(s), ${j.changedFiles.length} changed file(s)`);
    for (const c of j.checks) lines.push(`    ${c.observed ? "observed" : "claimed"} check ${c.name}: exit ${c.exitCode ?? "unknown"}`);
    for (const c of j.criteria) lines.push(`    ${c.id}: ${c.status.replace("_", " ")}${c.note ? ` (${c.note})` : ""}`);
    for (const b of j.blockers) lines.push(`    blocker: ${b}`);
    for (const r of j.risks) lines.push(`    risk: ${r}`);
    if (!j.checks.some((c) => c.observed)) missing.push(`No check was observed running for ${path.basename(j.project)}`);
    if (j.criteria.some((c) => c.status !== "claimed_pass")) missing.push(`Some criteria for ${path.basename(j.project)} are not claimed passing`);
  }
  if (!e.jobs.length) missing.push("EZ Coder Play exported no job evidence");
  missing.push(e.verifiedBy ? "DAVE has not seen the client confirm it" : "Nobody has verified the work yet; the completion is a claim");
  return { lines: lines.slice(0, 60), missing: missing.slice(0, 6) };
}

/**
 * "Looks done?" for the open meeting promises behind the linked items, once Play reports the objective completed or
 * verified. Only suggests (status looks_done); never closes. Evidence ids are per state, so a "Not yet" on a completion
 * can be asked again once the operator verified it, but never twice for the same evidence.
 */
export function suggestPromisesFromPlay(db: Db, e: PlayEvidence, items: IntelItem[], at: string): string[] {
  if (e.state !== "completed" && e.state !== "verified") return [];
  const meetingIds = [...new Set(items.flatMap((i) => i.provenance.filter((p) => p.sourceKind === "meeting" && p.sourceId).map((p) => p.sourceId as string)))].sort();
  if (!meetingIds.length) return [];
  const store = meetingStore(db);
  const note = e.state === "verified"
    ? "Looks done: EZ Coder Play work was verified by the operator. Confirm the client has it before closing the promise."
    : "Looks done: EZ Coder Play reports the work completed (a claim, not verified). Review the evidence before closing the promise.";
  const out: string[] = [];
  for (const id of meetingIds) {
    if (store.suggestStatus(id, { status: "done", source: "evidence", evidence: [`play:${e.objectiveId}:${e.state}`], note }, at)) out.push(id);
  }
  return out;
}
