/** Read-only, current-state projection. Neither the objective queue nor briefing/skip cursors are inputs. */
import type { Db } from "../db/index.ts";
import { DUE_SOON_DAYS, FOLLOW_UP_DAYS } from "../meetings/attention.ts";
import { effectiveStrength } from "../meetings/obligation.ts";
import type { MeetingItem } from "../meetings/types.ts";
import { isOpen } from "./scope.ts";
import { hash, itemId } from "./store.ts";
import type { Attention, AttentionCheck, AttentionState, IntelItem, Proposal } from "./types.ts";

const DAY = 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString();
const cmp = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
const rank = { overdue: 0, decision: 1, due_soon: 2, follow_up: 3 };

function dueDay(value: string | null): number | undefined {
  if (!value || !/^\d{4}-\d\d-\d\d$/.test(value)) return;
  const ms = Date.parse(`${value}T00:00:00Z`);
  if (Number.isFinite(ms) && iso(ms).slice(0, 10) === value) return ms;
}

type PromiseRow = Pick<MeetingItem, "id" | "text" | "quote" | "speakerRole" | "status" | "meetingAt" | "dueDate" | "statusChangedAt"> & {
  projectId: string; projectName: string; strength: MeetingItem["strength"] | null;
};

/** No UI list limit. Only legacy rows need the quote locally for strength classification. */
function livePromises(db: Db): PromiseRow[] {
  const rows = db.prepare(`SELECT i.id, i.project_id projectId, p.name projectName, i.text, i.strength,
    CASE WHEN i.strength IS NULL THEN i.quote ELSE '' END quote, i.speaker_role speakerRole,
    i.due_date dueDate, i.status, i.status_changed_at statusChangedAt, COALESCE(m.started_at,m.created_at) meetingAt
    FROM meeting_items i JOIN meetings m ON m.recording_id=i.recording_id JOIN projects p ON p.id=i.project_id
    WHERE m.status!='forgotten' AND i.kind='commitment' AND i.status IN ('open','looks_done')
    ORDER BY meetingAt DESC, i.id`).all() as PromiseRow[];
  return rows.filter((m) => effectiveStrength({ ...m, kind: "commitment" }) === "firm");
}

/** Only explicit links count. A newer revision can invalidate verification, never confer it. */
function workTimes(db: Db): Map<string, number> {
  const rows = db.prepare(`SELECT i.id, MAX(w.at) at FROM work_events w,
    json_each(CASE WHEN json_valid(w.item_ids_json) THEN w.item_ids_json ELSE '[]' END) link
    JOIN intel_items i ON i.id=link.value AND i.project_id=w.project_id
    WHERE w.link='explicit' AND w.outcome NOT IN ('failed','aborted') AND i.kind='commitment'
    AND i.status IN ('open','in_progress') GROUP BY i.id`).all() as { id: string; at: string }[];
  return new Map(rows.filter((r) => Number.isFinite(Date.parse(r.at))).map((r) => [r.id, Date.parse(r.at)]));
}

type Subject = { projectId: string; plan?: IntelItem; sources: PromiseRow[] };

/** Fold repeated mentions into the plan identity, including before the first reconcile. Keep closed
 * plan items in the index so their old meeting rows cannot resurrect a reminder. */
function subjects(items: IntelItem[], promises: PromiseRow[]): Map<string, Subject> {
  const result = new Map<string, Subject>();
  const linked = new Map<string, IntelItem>();
  for (const plan of items) {
    if (plan.kind !== "commitment") continue;
    result.set(plan.id, { projectId: plan.projectId, plan, sources: [] });
    for (const p of plan.provenance) if (p.sourceKind === "meeting" && p.sourceId) linked.set(p.sourceId, plan);
  }
  for (const m of promises) {
    const plan = linked.get(m.id);
    const key = plan?.projectId === m.projectId ? plan.id : itemId(m.projectId, "commitment", m.text);
    const subject = result.get(key) ?? { projectId: m.projectId, sources: [] };
    subject.sources.push(m);
    result.set(key, subject);
  }
  return result;
}

function evaluate(now: number, key: string, subject: Subject, workAt: number | undefined,
  blocked: boolean, pending: Proposal[]): AttentionCheck | null {
  const { plan, projectId, sources } = subject;
  const latest = sources[0];
  if (plan && !isOpen(plan)) return null;
  // Confirming an inferred promise locks its plan. It doesn't make a demoted/closed source firm again.
  if (!latest && (!plan || plan.basis !== "confirmed" || (plan.provenance.some((p) => p.sourceKind === "meeting") &&
    !plan.provenance.some((p) => p.sourceKind === "human")))) return null;

  const owner = plan?.owner ?? (latest?.speakerRole === "client" ? "client" : latest?.speakerRole === "unknown" ? "unknown" : "me");
  const reasons: AttentionCheck["reasons"] = [];
  const decisions = new Set<AttentionCheck["decisions"][number]>();
  // The current plan date (including an explicit removal) stands until a proposed change is accepted.
  const due = dueDay(plan ? plan.dueDate : latest?.dueDate ?? null);
  const review = due === undefined ? undefined : due - DUE_SOON_DAYS * DAY;
  if (due === undefined) reasons.push("date_unknown");
  else if (now >= due + DAY) reasons.push("past_due");
  else if (review !== undefined && now >= review) reasons.push("review_window");

  let evidence = plan?.evidenceState ?? "unknown";
  const verified = Date.parse(plan?.verifiedAt ?? "");
  if (workAt !== undefined && evidence === "verified" && workAt > verified) {
    reasons.push("proof_outdated");
    decisions.add("recheck_work");
    evidence = "implementation_observed";
  } else if (workAt !== undefined && ["unknown", "not_implemented"].includes(evidence)) {
    evidence = "implementation_observed";
  }
  const unverified = evidence === "implementation_observed" || evidence === "unverified";
  if (unverified) reasons.push("work_unverified");
  if (evidence === "verified") {
    reasons.push("verified_not_closed");
    decisions.add("confirm_delivery");
  }
  if (sources.some((m) => m.status === "looks_done")) {
    reasons.push("looks_done");
    decisions.add("review_suggestion");
  }
  if (blocked || evidence === "blocked") reasons.push("blocked");
  const proposals = pending.filter((p) => p.projectId === projectId && p.material);
  for (const p of proposals) decisions.add(p.kind);
  if (proposals.length) reasons.push("pending_proposal");

  // Deadlines cap the interval. Polls, project activity and reconciliation timestamps never move it.
  const anchors = [plan?.lastSupportedAt, latest?.meetingAt, ...sources.map((m) => m.statusChangedAt)]
    .map((v) => Date.parse(v ?? "")).filter(Number.isFinite);
  if (workAt !== undefined) anchors.push(workAt);
  // A stored event has its own date. Re-reading or accepting the same evidence later isn't fresh work.
  if (plan && ((unverified && workAt === undefined) || evidence === "blocked")) anchors.push(Date.parse(plan.updatedAt));
  const anchor = anchors.reduce((a, b) => Number.isFinite(b) && b > a ? b : a, -Infinity);
  const interval = unverified || reasons.includes("blocked") ? DAY : FOLLOW_UP_DAYS * DAY;
  const followUp = (Number.isFinite(anchor) ? anchor : Date.parse(plan?.createdAt ?? "")) + interval;
  const decisionTimes = [
    ...proposals.map((p) => p.createdAt),
    ...sources.filter((m) => m.status === "looks_done").map((m) => m.statusChangedAt ?? m.meetingAt),
    ...(evidence === "verified" ? [plan?.verifiedAt ?? plan?.updatedAt] : []),
  ].map((v) => Date.parse(v ?? "")).filter(Number.isFinite);
  if (decisions.has("recheck_work") && workAt !== undefined) decisionTimes.push(workAt);
  const check = Math.min(review ?? Infinity, Number.isFinite(followUp) ? followUp : Infinity, ...decisionTimes);
  if (!Number.isFinite(check)) return null;
  if (now >= followUp) reasons.push("check_due");
  return {
    id: hash("attention", projectId, key), projectId, owner, evidence, reasons, decisions: [...decisions].sort(),
    nextCheckAt: iso(check), ...(due !== undefined && review !== undefined ? { dueAt: iso(due + DAY - 1), reviewBy: iso(review) } : {}),
  };
}

export function commitmentAttention(db: Db, at: Date, items: IntelItem[], pending: Proposal[], names: Map<string, string>, hidden: Set<string>): AttentionState {
  const attention: Attention[] = [];
  const attentionPlan: AttentionCheck[] = [];
  const openBlockers = new Map(items.filter((i) => i.kind === "blocker" && isOpen(i)).map((i) => [i.id, i.projectId]));
  const proposals = new Map<string, Proposal[]>();
  for (const p of pending) if (p.itemId) proposals.set(p.itemId, [...(proposals.get(p.itemId) ?? []), p]);
  for (const row of db.prepare("SELECT project_id FROM project_overrides WHERE hidden=1").all()) hidden.add(String(row.project_id));
  const work = items.some((i) => i.kind === "commitment" && isOpen(i)) ? workTimes(db) : new Map<string, number>();
  for (const [key, subject] of subjects(items, livePromises(db))) {
    const { projectId, plan, sources } = subject;
    if (hidden.has(projectId)) continue;
    const blocked = plan?.dependsOn.some((id) => openBlockers.get(id) === projectId) ?? false;
    const check = evaluate(at.getTime(), key, subject, work.get(key), blocked, proposals.get(key) ?? []);
    if (!check) continue;
    attentionPlan.push(check);
    const { id, dueAt, nextCheckAt, reasons } = check;
    const kind = reasons.includes("past_due") ? "overdue" : reasons.includes("review_window") ? "due_soon"
      : check.decisions.length ? "decision" : reasons.includes("check_due") ? "follow_up" : null;
    if (!kind) continue;
    const projectName = names.get(projectId) ?? sources[0]?.projectName ?? projectId;
    attention.push({ id, projectId, projectName, kind, ...(dueAt ? { dueAt } : {}), nextCheckAt });
  }
  attention.sort((a, b) => rank[a.kind] - rank[b.kind] || cmp(a.dueAt ?? "~", b.dueAt ?? "~") ||
    cmp(a.nextCheckAt ?? "", b.nextCheckAt ?? "") || cmp(a.id, b.id));
  attentionPlan.sort((a, b) => cmp(a.nextCheckAt, b.nextCheckAt) || cmp(a.id, b.id));
  return { attention, attentionPlan };
}
