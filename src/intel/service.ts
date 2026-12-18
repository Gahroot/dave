import type { Db } from "../db/index.ts";
import type { Portfolio, PortfolioProject } from "../shared/types.ts";
import { deliveryRepo } from "../db/delivery-repo.ts";
import { meetingStore } from "../meetings/store.ts";
import type { MeetingItem } from "../meetings/types.ts";
import type {
  Basis, ChangeEntry, DeliveryPlan, EvidenceState, FocusState, Freshness, IntelItem, ItemKind, ItemStatus, Lane, MarkableStep, Objective, Owner,
  ProjectFocusRow, ProjectIntel, ProjectOutcome, Proposal, ReadinessLevel, SourceHealth, DeliveryStage,
  DirectionApi, DirectionNote, DirectionPatch, ProjectDirection,
} from "./types.ts";
import { DIRECTION_NOTE_MAX_CHARS, LANES, PRIORITY_MAX, PRIORITY_MIN, READINESS_LEVELS } from "./types.ts";
import { commitmentAttention } from "./attention.ts";
import { directionStore } from "./direction-store.ts";
import { daily, type DailyBrief } from './daily.ts';
import { readBriefs, coverage } from './daily-store.ts';
import { hash, intelStore, itemId, type IntelStore, type StoredOutcome } from "./store.ts";
import { reconcileProject, type IntelModelHook, type ReconcileInput, type ReconcileReport } from "./reconcile.ts";
import { deriveStage, projectOutcome, readinessWithSteps } from "./outcome.ts";
import { computeGaps, prioritizeAll, type PrioritizeProject, type ProjectObjectives } from "./prioritize.ts";
import { deliveryPlan, nextMoveText, proposalOrder, type DeliveryInput } from "./delivery.ts";
import type { RecommendationSnapshot } from "./ledger-types.ts";
import type { WorkEvidence } from "../work/types.ts";

export class IntelError extends Error {
  readonly code: "invalid" | "not-found" | "conflict";
  constructor(code: IntelError["code"], message: string) { super(message); this.code = code; }
}

export const ITEM_KINDS: readonly ItemKind[] = ["requirement", "milestone", "commitment", "blocker", "decision", "exclusion"];
export const ITEM_STATUSES: readonly ItemStatus[] = ["open", "in_progress", "done", "dropped", "obsolete"];
export const EVIDENCE_STATES: readonly EvidenceState[] = ["not_implemented", "implementation_observed", "unverified", "verified", "blocked", "unknown"];
export const OWNERS: readonly Owner[] = ["me", "client", "third_party", "unknown"];

const AGING_MS = 2 * 3_600_000;
const STALE_MS = 24 * 3_600_000;

export type IntelServiceOptions = {
  latest: () => Portfolio | null;
  /**
   * A cheap key that changes whenever `latest()` would return a different snapshot (the snapshot row id). When given,
   * the parsed snapshot is reused until the key changes instead of being read and parsed on every project lookup.
   * Without it, `latest()` is called each time.
   */
  latestRevision?: () => string | null;
  now?: () => Date;
  /** Off by default. Core rules never need it; tests never provide one. */
  hook?: IntelModelHook;
  intervalMs?: number;
  /** Called after rejecting a "Confirm commitment" decision, with its meeting item ids. Failures are ignored. */
  onCommitmentRejected?: (meetingItemIds: string[]) => void;
  /** Linked work events for one project (the work watcher). Read during gather; failures mean "none". */
  play?: () => import("../work/play-evidence.ts").PlayEvidence[];
  workEvidence?: (projectId: string) => WorkEvidence[];
  /**
   * Called inside the same transaction, right after the objectives are recorded, whenever DAVE re-ranks (reconcile,
   * meeting change, human edit). The recommendation ledger observes through it. Failures are ignored.
   */
  onRecommendations?: (snapshot: RecommendationSnapshot) => void;
};

export type ItemFields = Partial<{
  title: string; detail: string | null; status: ItemStatus; evidenceState: EvidenceState; owner: Owner; dueDate: string | null;
  acceptance: string[]; locked: boolean; readinessReached: ReadinessLevel | null; confirm: boolean; lane: Lane | null; goal: string | null;
}>;

/** One finish-line item pulled from a pasted agreement, after you ticked it. */
export type FinishLineInput = { title: string; detail?: string | null; acceptance?: string[]; goal?: string | null };
export const MAX_ACCEPTANCE_CRITERIA = 20;
/** "Matters most now" holds at most this many items. */
export const MAX_FOCUS_ITEMS = 20;
/** Notes returned with a project's direction (newest first). */
const DIRECTION_NOTES_SHOWN = 200;

export function intelService(db: Db, options: IntelServiceOptions) {
  const now = options.now ?? (() => new Date());
  const projectName = (id: string): string => {
    const p = findProject(id);
    if (p) return p.name;
    const row = db.prepare("SELECT canonical_path FROM projects WHERE id=?").get(id) as { canonical_path?: string } | undefined;
    return row?.canonical_path ? (row.canonical_path.split(/[\\/]/).filter(Boolean).pop() ?? id) : id;
  };
  const store: IntelStore = intelStore(db, projectName);
  const meetings = meetingStore(db);
  const directions = directionStore(db);
  let timer: ReturnType<typeof setInterval> | null = null;

  // The scan snapshot is large (hundreds of KB of JSON) and was read and parsed on every project-name lookup, which
  // made one focus or proposal read take tens of seconds. Reuse the parsed snapshot (read-only here) while its
  // revision is unchanged, with the projects indexed by id.
  let latestMemo: { rev: string | null; value: Portfolio | null; all: PortfolioProject[]; byId: Map<string, PortfolioProject> } | null = null;
  function snapshot(): { value: Portfolio | null; all: PortfolioProject[]; byId: Map<string, PortfolioProject> } {
    const rev = options.latestRevision ? options.latestRevision() : undefined;
    if (rev !== undefined && latestMemo && latestMemo.rev === rev) return latestMemo;
    const value = options.latest();
    const all = value ? [...value.active, ...value.other] : [];
    const byId = new Map<string, PortfolioProject>();
    for (const p of all) if (!byId.has(p.id)) byId.set(p.id, p);
    const fresh = { rev: rev ?? null, value, all, byId };
    latestMemo = rev !== undefined ? fresh : null;
    return fresh;
  }
  function allProjects(): PortfolioProject[] { return [...snapshot().all]; }
  function findProject(id: string): PortfolioProject | undefined { return snapshot().byId.get(id); }
  function knownProject(id: string): boolean {
    return !!findProject(id) || !!db.prepare("SELECT 1 FROM projects WHERE id=?").get(id) || store.items(id).length > 0 || !!store.outcome(id);
  }
  function projectIds(): string[] {
    const ids = new Set(allProjects().map((p) => p.id));
    for (const i of store.allItems()) ids.add(i.projectId);
    for (const id of store.outcomeProjects()) ids.add(id);
    for (const p of store.pendingProposals()) ids.add(p.projectId);
    return [...ids].sort();
  }

  function sourceHealth(): SourceHealth[] {
    const out: SourceHealth[] = [];
    const settings = meetings.settings();
    const sync = meetings.syncState();
    if (!settings.connectedAt) out.push({ source: "fathom", state: "not_connected", lastSyncAt: sync.lastSuccessAt, detail: "Fathom is not connected" });
    else if (sync.keyState === "invalid") out.push({ source: "fathom", state: "unavailable", lastSyncAt: sync.lastSuccessAt, detail: sync.lastError ?? "Fathom key rejected" });
    else if (sync.failures > 0 || sync.backoffUntil) out.push({ source: "fathom", state: "degraded", lastSyncAt: sync.lastSuccessAt, detail: sync.lastError ?? "Recent sync failures" });
    else out.push({ source: "fathom", state: "ok", lastSyncAt: sync.lastSuccessAt, detail: null });
    const latest = snapshot().value;
    if (!latest) out.push({ source: "git", state: "unavailable", lastSyncAt: null, detail: "No project scan has run yet" });
    else {
      const bad = [...latest.active, ...latest.other].filter((p) => p.scanStatus === "unavailable" || p.scanStatus === "cached" || !p.exists);
      out.push({ source: "git", state: bad.length ? "degraded" : "ok", lastSyncAt: latest.generatedAt, detail: bad.length ? `${bad.length} project(s) use cached or unavailable repository data` : null });
    }
    const plans = db.prepare("SELECT COUNT(*) AS n FROM delivery_plans").get() as { n: number };
    out.push({ source: "delivery-plan", state: plans.n ? "ok" : "not_connected", lastSyncAt: null, detail: plans.n ? null : "No delivery plans yet" });
    return out;
  }

  function gather(id: string): ReconcileInput {
    const p = findProject(id);
    let goal: string | null = null;
    let milestones: ReconcileInput["milestones"] = [];
    try {
      const state = deliveryRepo(db).read(id);
      goal = state.goal?.goal ?? null;
      const plan = state.plans.find((x) => x.id === state.currentPlanId) ?? state.plans[state.plans.length - 1];
      milestones = (plan?.milestones ?? []).map((m) => ({ id: m.id, position: m.position, title: m.title, outcome: m.outcome, acceptance: m.acceptance, status: m.status, blockedReason: m.blockedReason, dependencies: m.dependencies }));
    } catch { /* project has no delivery record */ }
    let meetingItems: MeetingItem[] = [];
    let meetingList: ReconcileInput["meetings"] = [];
    try {
      meetingItems = meetings.items({ projectId: id, limit: 2000 });
      const last = meetings.lastMeetingFor(id);
      const seen = new Map<string, ReconcileInput["meetings"][number]>();
      for (const m of meetingItems) seen.set(m.recordingId, { recordingId: m.recordingId, title: m.meetingTitle, at: m.meetingAt, headline: null });
      if (last) seen.set(last.recordingId, { recordingId: last.recordingId, title: last.title, at: last.at, headline: last.summary?.headline ?? null });
      meetingList = [...seen.values()].sort((a, b) => b.at.localeCompare(a.at) || a.recordingId.localeCompare(b.recordingId));
    } catch { /* meetings unavailable: keep stored plan */ }
    const act = p?.activity;
    let workEvents: WorkEvidence[] = [];
    try { workEvents = options.workEvidence?.(id) ?? []; } catch { workEvents = []; }
    return {
      projectId: id, projectName: projectName(id), goal,
      summary: p ? { recentFocus: p.summary.recentFocus, completed: p.summary.completed, unfinished: p.summary.unfinished } : null,
      commits: act ? act.recentCommitSubjects.map((subject, i) => ({ subject, at: i === 0 ? act.lastCommitAt : null })) : [],
      tasks: (p?.tasks ?? []).map((t) => ({ id: t.id, title: t.title, status: t.status, summary: t.summary, updatedAt: t.updatedAt })),
      meetingItems, meetings: meetingList, milestones, sources: sourceHealth(), workEvents,
    };
  }

  function freshnessOf(projectId: string, sources: SourceHealth[]): Freshness {
    const rec = store.reconciled(projectId);
    if (!rec) return "never";
    const age = now().getTime() - Date.parse(rec.at);
    let f: Freshness = age > STALE_MS ? "stale" : age > AGING_MS ? "aging" : "fresh";
    if (f === "fresh" && sources.some((s) => s.state === "degraded" || s.state === "unavailable")) f = "aging";
    return f;
  }

  function prioritizeInput(projectId: string, sources: SourceHealth[]): PrioritizeProject {
    const items = store.items(projectId);
    const p = findProject(projectId);
    const hasActivity = !!(p && (p.activity.lastCommitAt || p.tasks.length));
    const outcome = store.outcome(projectId);
    const readiness = readinessWithSteps(items, outcome);
    const fresh = freshnessOf(projectId, sources);
    const down = sources.filter((s) => s.state === "degraded" || s.state === "unavailable");
    const uncertain = fresh === "stale" || fresh === "never" ? (fresh === "never" ? "This project has never been reconciled." : `Last reconciled ${store.reconciled(projectId)?.at ?? "a long time ago"}; information may be out of date.`)
      : down.length ? `Using stored data; ${down.map((s) => s.source).join(", ")} ${down.length > 1 ? "are" : "is"} not fully available.` : null;
    return {
      projectId, projectName: projectName(projectId), items,
      stage: outcome?.stageOverride ?? deriveStage(items, readiness, hasActivity), readiness, hasOutcome: !!outcome,
      outcomeDraftPending: store.proposals(projectId).some((x) => x.kind === "outcome_draft" && x.status === "pending"), uncertain,
      ...directionInput(projectId, items),
    };
  }

  /** Focus ids that no longer exist (or moved project) are dropped at read time. */
  function liveFocus(projectId: string, ids: string[], items: IntelItem[] = store.items(projectId)): string[] {
    const known = new Set(items.map((i) => i.id));
    return ids.filter((id) => known.has(id));
  }
  /** Only adds `direction` when something is set, so an unset direction ranks exactly as before. */
  function directionInput(projectId: string, items: IntelItem[]): Pick<PrioritizeProject, "direction"> {
    const d = directions.get(projectId);
    if (!d) return {};
    const focusItemIds = liveFocus(projectId, d.focusItemIds, items);
    if (d.priority === null && !focusItemIds.length) return {};
    return { direction: { priority: d.priority, focusItemIds } };
  }

  /** Everything the pure delivery core needs for one project. Meetings are optional: a failure means "never seen". */
  function deliveryInput(projectId: string, items: IntelItem[] = store.items(projectId), pending: Proposal[] = store.proposals(projectId).filter((x) => x.status === "pending")): DeliveryInput {
    let lastClientMeetingAt: string | null = null;
    try { lastClientMeetingAt = meetings.lastMeetingFor(projectId)?.at ?? null; } catch { /* meetings unavailable */ }
    return {
      projectId, projectName: projectName(projectId), now: now(), outcome: store.outcome(projectId),
      draftPending: pending.some((x) => x.kind === "outcome_draft"), items, pending,
      agentTasks: (findProject(projectId)?.tasks ?? []).map((t) => ({ title: t.title, status: t.status, summary: t.summary })),
      lastClientMeetingAt,
    };
  }

  function compute(sources = sourceHealth()): { inputs: PrioritizeProject[]; byProject: Map<string, ProjectObjectives>; queue: Objective[] } {
    const inputs = projectIds().map((id) => prioritizeInput(id, sources));
    return { inputs, ...prioritizeAll(inputs, now()) };
  }

  /** Records the objectives, then lets the ledger observe the same ranking. Call inside store.tx. */
  function record(ranked: { byProject: Map<string, ProjectObjectives>; queue: Objective[] }, trigger: string): void {
    recordObjectives(ranked.byProject, trigger);
    if (!options.onRecommendations) return;
    try { options.onRecommendations({ byProject: ranked.byProject, queue: ranked.queue, trigger, at: now().toISOString() }); } catch { /* the ledger never blocks a reconcile */ }
  }

  /** Records why a recommendation changed; unchanged objectives write nothing. */
  function recordObjectives(byProject: Map<string, ProjectObjectives>, trigger: string): void {
    const at = now().toISOString();
    for (const [projectId, r] of byProject) {
      const o = r.objective;
      if (!o) continue;
      const prev = store.snapshot(projectId);
      if (prev?.objectiveId === o.id) continue;
      const why = o.scoreReasons[0]?.detail ?? "no reason recorded";
      store.addChange({ projectId, kind: "objective_changed", itemId: o.targetItemIds[0] ?? null,
        summary: `Next objective ${prev ? `changed from "${prev.objective}" to` : "set to"} "${o.objective}" because ${why}. Triggered by: ${trigger}`,
        sources: o.evidence.slice(0, 3).map((e) => e.label) }, at);
      store.saveSnapshot({ projectId, objectiveId: o.id, objective: o.objective, score: o.score, reasons: o.scoreReasons, chosenAt: at });
    }
  }

  async function reconcile(projectId?: string): Promise<ReconcileReport[]> {
    const ids = projectId ? [projectId] : projectIds();
    const reports: ReconcileReport[] = [];
    for (const id of ids) {
      const input = gather(id);
      let extra: Awaited<ReturnType<NonNullable<IntelServiceOptions["hook"]>["extraFacts"]>> = [];
      if (options.hook) { try { extra = await options.hook.extraFacts(input); } catch { extra = []; } }
      reports.push(reconcileProject(store, input, now(), extra));
    }
    const ranked = compute();
    store.tx(() => record(ranked, "reconcile"));
    return reports;
  }
  /** Synchronous variant for hooks that cannot await (meeting onChanged). Core rules are synchronous anyway. */
  function reconcileSync(projectId?: string): ReconcileReport[] {
    const reports = (projectId ? [projectId] : projectIds()).map((id) => reconcileProject(store, gather(id), now()));
    const ranked = compute();
    store.tx(() => record(ranked, "meeting change"));
    return reports;
  }

  const day = (): string => now().toISOString().slice(0, 10);

  function currentBriefs(inp: PrioritizeProject, choices: ProjectObjectives | undefined): DailyBrief[] {
    const proposals = store.proposals(inp.projectId).filter(q=>q.status==='pending');
    if (!inp.items.length && !proposals.length) return [];
    const direction = directions.get(inp.projectId);
    return readBriefs(db, {proposals,projectId:inp.projectId, projectName:inp.projectName, items:inp.items,
      objectives: choices ? [...(choices.objective ? [choices.objective] : []), ...choices.others] : [],
      meetings:meetings.items({projectId:inp.projectId,limit:5000}), now:now(), tasks:findProject(inp.projectId)?.tasks,
      focus:direction?.focusItemIds, priority:direction?.priority, targetDate:store.outcome(inp.projectId)?.targetDate,
      play:options.play?.()});
  }

  function focus(): FocusState {
    const sources = sourceHealth();
    const { inputs, byProject, queue } = compute(sources);
    const pending = store.pendingProposals();
    const decisions = [...pending].sort(proposalOrder);
    const hidden = new Set(snapshot().value?.hidden.map(p => p.id));
    const allBriefs: DailyBrief[] = [];
    const rows: ProjectFocusRow[] = inputs.filter(p => !hidden.has(p.projectId)).map((inp): ProjectFocusRow => {
      const items = inp.items;
      const plan = deliveryPlan(deliveryInput(inp.projectId, items, pending.filter((x) => x.projectId === inp.projectId)));
      const outcome = projectOutcome(store, inp.projectId, items, !!findProject(inp.projectId)?.activity.lastCommitAt);
      const reached = items.map((i) => i.readinessReached).filter((x): x is ReadinessLevel => x !== null);
      const top = READINESS_LEVELS.filter((l) => reached.includes(l)).pop() ?? null;
      const ms = items.filter((i) => i.kind === "milestone" && i.status !== "dropped" && i.status !== "obsolete");
      const next = items.filter((i) => i.kind === "commitment" && (i.status === "open" || i.status === "in_progress") && i.dueDate).sort((a, b) => (a.dueDate ?? "").localeCompare(b.dueDate ?? "") || a.id.localeCompare(b.id))[0];
      const rec = store.reconciled(inp.projectId);
      const dir = directions.get(inp.projectId);
      const briefs = currentBriefs(inp,byProject.get(inp.projectId));
      allBriefs.push(...briefs);
      return {
        projectId: inp.projectId, projectName: inp.projectName, stage: inp.stage, outcome: outcome?.desiredOutcome ?? null, outcomeBasis: outcome?.basis ?? null,
        objective: byProject.get(inp.projectId)?.objective ?? null, readinessReached: top,
        counts: {
          requirements: items.filter((i) => i.kind === "requirement" && i.status !== "dropped" && i.status !== "obsolete").length,
          milestonesDone: ms.filter((i) => i.status === "done").length, milestonesTotal: ms.length,
          openBlockers: items.filter((i) => i.kind === "blocker" && (i.status === "open" || i.status === "in_progress")).length,
          pendingProposals: pending.filter((x) => x.projectId === inp.projectId).length,
        },
        nextCommitment: next?.dueDate ? { title: next.title, dueDate: next.dueDate } : null,
        freshness: freshnessOf(inp.projectId, sources), lastReconciledAt: rec?.at ?? null,
        delivery: plan.progress, nextMove: briefs[0]?.action ?? nextMoveText(plan),
        paidWhen: dir?.paidWhen ?? null, priority: dir?.priority ?? null,
      };
    }).filter((r) => r.objective || r.counts.requirements || r.counts.milestonesTotal || r.counts.pendingProposals || r.outcome || r.lastReconciledAt)
      .sort((a, b) => (queue.findIndex((o) => o.projectId === a.projectId) + 1 || 9999) - (queue.findIndex((o) => o.projectId === b.projectId) + 1 || 9999) || a.projectName.localeCompare(b.projectName) || a.projectId.localeCompare(b.projectId));
    const at = now();
    const horizon = new Date(at.getTime() + 14 * 86_400_000).toISOString().slice(0, 10);
    const names = new Map(inputs.map((i) => [i.projectId, i.projectName]));
    const all = inputs.flatMap((i) => i.items);
    const recs = store.allReconciled().map((r) => r.at).sort();
    return {
      daily: daily(allBriefs,coverage(db,at,sources)),
      generatedAt: at.toISOString(), top: queue[0] ?? null, queue, projects: rows, decisions,
      ...commitmentAttention(db, at, all, pending, names, new Set(snapshot().value?.hidden.map((p) => p.id))),
      external: {
        blockers: all.filter((i) => i.kind === "blocker" && (i.status === "open" || i.status === "in_progress") && (i.owner === "client" || i.owner === "third_party"))
          .sort((a, b) => a.projectId.localeCompare(b.projectId) || a.id.localeCompare(b.id))
          .map((i) => ({ itemId: i.id, text: i.title, owner: i.owner, projectId: i.projectId, projectName: names.get(i.projectId) ?? i.projectId })),
        commitments: all.filter((i) => i.kind === "commitment" && (i.status === "open" || i.status === "in_progress") && i.dueDate && i.dueDate <= horizon)
          .sort((a, b) => (a.dueDate ?? "").localeCompare(b.dueDate ?? "") || a.id.localeCompare(b.id))
          .map((i) => ({ itemId: i.id, projectId: i.projectId, projectName: names.get(i.projectId) ?? i.projectId, title: i.title, dueDate: i.dueDate, owner: i.owner })),
      },
      recentChanges: store.recentChanges(20), sources, lastReconciledAt: recs[recs.length - 1] ?? null,
    };
  }

  function projectIntel(id: string): ProjectIntel {
    if (!knownProject(id)) throw new IntelError("not-found", "Unknown project");
    const sources = sourceHealth();
    const inp = prioritizeInput(id, sources);
    const objectives = prioritizeAll([inp], now()).byProject.get(id) ?? { objective: null, others: [] };
    const outcome: ProjectOutcome | null = projectOutcome(store, id, inp.items, !!findProject(id)?.activity.lastCommitAt);
    const proposals = store.proposals(id);
    const plan: DeliveryPlan = deliveryPlan(deliveryInput(id, inp.items, proposals.filter((x) => x.status === "pending")));
    return {
      projectId: id, projectName: inp.projectName, daily: daily(currentBriefs(inp,objectives),coverage(db,now(),sources)), outcome, items: inp.items, objective: objectives.objective, otherActions: objectives.others, plan,
      proposals: proposals.sort((a, b) => (a.status === "pending" ? 0 : 1) - (b.status === "pending" ? 0 : 1) || b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id)),
      history: store.changes(id, 50), gaps: computeGaps(inp), freshness: freshnessOf(id, sources), lastReconciledAt: store.reconciled(id)?.at ?? null,
      direction: readDirection(id, inp.items),
    };
  }

  /** One explicit owner decision per deliverable, never per checkbox. Revalidate under the write lock. */
  function fileBrief(projectId: string, revision: string, op: 'combine'|'split'|'handed'|'return'|'verify'|'recall', value?: string): ProjectIntel {
    const at = now().toISOString();
    store.tx(() => {
      const pi = projectIntel(projectId);
      const briefs = pi.daily?.briefs ?? [];
      const b = briefs.find(x => x.revision === revision);
      if (!b) throw new IntelError('conflict','This brief has changed. Refresh and review the new version.');
      const other = briefs.find(x => x.revision === value);
      if (op === 'combine' && (!other?.prd || !b.prd || b === other)) throw new IntelError('invalid','Choose two deliverables in the same project.');
      if (op === 'handed' && (b.move !== 'delegate' || !b.actionable)) throw new IntelError('conflict','This brief is not ready for delegation.');
      if (op === 'return' && (!value?.trim() || value.length > 1000)) throw new IntelError('invalid','Describe only the remaining gap.');
      const ids = op === 'combine' ? [...b.itemIds,...other!.itemIds] : op === 'split' ? b.itemIds : b.activeIds;
      const items = pi.items.filter(i => ids.includes(i.id));
      if (!ids.length || items.length !== ids.length || items.length > 500) throw new IntelError('invalid','Invalid scope.');
      const batch = hash(projectId,...ids.sort());
      if (op === 'combine') {
        const sources = new Set(items.flatMap(i => i.provenance.filter(r => r.sourceKind === 'meeting').map(r => r.sourceId)));
        const orgs = new Set(meetings.items({projectId,limit:5000}).filter(m => sources.has(m.id)).map(m => [...m.companies].sort().join('|').toLowerCase()));
        if (orgs.size > 1) throw new IntelError('invalid','Keep separate clients apart.');
      }
      for (const i of items) {
        db.prepare('INSERT INTO brief_filing(item_id) VALUES (?) ON CONFLICT DO NOTHING').run(i.id);
        if (op === 'combine' || op === 'split') db.prepare('UPDATE brief_filing SET batch=? WHERE item_id=?').run(op === 'split' ? i.id : batch,i.id);
        else if (op === 'handed' || op === 'recall') {
          db.prepare('UPDATE brief_filing SET handed=? WHERE item_id=?').run(op === 'handed' ? at : null,i.id);
          store.updateItem({...i,sentAt:op === 'handed' ? at : null,updatedAt:at});
        } else {
          db.prepare('UPDATE brief_filing SET handed=NULL, reviewed=?, gap=? WHERE item_id=?').run(at,op === 'return' ? value!.trim() : null,i.id);
          if (op === 'verify') store.updateItem({...i,verifiedAt:at,evidenceState:'verified',status:'done',basis:'confirmed',readinessReached:i.readinessReached ?? 'code_complete',updatedAt:at});
          else store.updateItem({...i,verifiedAt:null,evidenceState:'not_implemented',status:'open',sentAt:null,basis:'confirmed',reopenCount:i.reopenCount+1,updatedAt:at});
        }
      }
      store.addChange({projectId,kind:'human_edit',summary:`Brief: ${op} — ${b.goal}`,itemId:null,sources:['human']},at);
    });
    refresh(projectId,'brief decision');
    return projectIntel(projectId);
  }

  // ---- human control -------------------------------------------------------------------------------------

  const humanProv = (label: string) => ({ sourceKind: "human" as const, sourceId: null, label, quote: null, observedAt: now().toISOString(), confidence: "high" as const, link: null });
  const refresh = (projectId: string, trigger: string): void => { const ranked = compute(); store.tx(() => record(ranked, trigger)); void projectId; };
  /** Real progress is you verifying: becoming verified stamps the moment, leaving verified clears it. */
  const stampVerified = (before: IntelItem, next: IntelItem, at: string): void => {
    if (next.evidenceState !== "verified") next.verifiedAt = null;
    else if (before.evidenceState !== "verified" || !next.verifiedAt) next.verifiedAt = at;
  };
  const isWorkKind = (k: ItemKind): boolean => k === "requirement" || k === "milestone";

  /** Delivery fields survive every outcome save; the first save is the moment the finish line was confirmed. */
  const deliveryFields = (prev: StoredOutcome | null, at: string): Pick<StoredOutcome, "confirmedAt" | "startDate" | "targetDate" | "liveAt" | "usingAt" | "signedOffAt" | "lastDemoAt"> => ({
    confirmedAt: prev?.confirmedAt ?? at, startDate: prev?.startDate ?? null, targetDate: prev?.targetDate ?? null,
    liveAt: prev?.liveAt ?? null, usingAt: prev?.usingAt ?? null, signedOffAt: prev?.signedOffAt ?? null, lastDemoAt: prev?.lastDemoAt ?? null,
  });
  const confirmedOutcome = (projectId: string): StoredOutcome => {
    if (!knownProject(projectId)) throw new IntelError("not-found", "Unknown project");
    const o = store.outcome(projectId);
    if (!o) throw new IntelError("conflict", "Confirm the finish line first");
    return o;
  };

  function putOutcome(projectId: string, v: { desiredOutcome: string; acceptanceCriteria: string[]; stage?: DeliveryStage; lock?: boolean; targetDate?: string | null; startDate?: string | null }): ProjectIntel {
    if (!knownProject(projectId)) throw new IntelError("not-found", "Unknown project");
    const at = now().toISOString();
    const prev = store.outcome(projectId);
    const kept = deliveryFields(prev, at);
    store.tx(() => {
      store.saveOutcome({
        projectId, desiredOutcome: v.desiredOutcome, acceptanceCriteria: v.acceptanceCriteria,
        stageOverride: v.stage ?? prev?.stageOverride ?? null, basis: "confirmed", locked: v.lock ?? prev?.locked ?? false,
        provenance: [...(prev?.provenance ?? []), humanProv("Edited by you")].slice(-10), updatedAt: at,
        ...kept, targetDate: v.targetDate === undefined ? kept.targetDate : v.targetDate, startDate: v.startDate === undefined ? kept.startDate : v.startDate,
      });
      store.addChange({ projectId, kind: "human_edit", summary: `Delivery outcome ${prev ? "edited" : "set"}: ${v.desiredOutcome.slice(0, 120)}`, sources: ["human"] }, at);
    });
    refresh(projectId, "outcome edit");
    return projectIntel(projectId);
  }

  function addItem(projectId: string, v: { kind: ItemKind; title: string; detail?: string | null; dueDate?: string | null; owner?: Owner; acceptance?: string[]; dependsOn?: string[] }): ProjectIntel {
    if (!knownProject(projectId)) throw new IntelError("not-found", "Unknown project");
    const id = itemId(projectId, v.kind, v.title);
    if (store.item(id)) throw new IntelError("conflict", "An equivalent item already exists");
    for (const d of v.dependsOn ?? []) if (store.item(d)?.projectId !== projectId) throw new IntelError("invalid", "Unknown dependency");
    const at = now().toISOString();
    const work = v.kind === "requirement" || v.kind === "milestone";
    store.tx(() => {
      store.insertItem({
        id, projectId, kind: v.kind, title: v.title, detail: v.detail ?? null, basis: "confirmed", status: v.kind === "decision" || v.kind === "exclusion" ? "done" : "open",
        evidenceState: work || v.kind === "commitment" ? "not_implemented" : "unknown", readinessTarget: work ? "usable_by_client" : null, readinessReached: null,
        owner: v.owner ?? (v.kind === "blocker" ? "client" : "me"), dueDate: v.dueDate ?? null, acceptance: v.acceptance ?? [], dependsOn: v.dependsOn ?? [], locked: false,
        provenance: [humanProv("Added by you")], lastSupportedAt: at, createdAt: at, updatedAt: at,
        lane: null, goal: null, verifiedAt: null, sentAt: null, reopenCount: 0,
      }, v.title);
      store.addChange({ projectId, kind: "human_edit", summary: `Added ${v.kind}: ${v.title}`, itemId: id, sources: ["human"] }, at);
    });
    refresh(projectId, "item added");
    return projectIntel(projectId);
  }

  function patchItem(id: string, v: ItemFields): ProjectIntel {
    const item = store.item(id);
    if (!item) throw new IntelError("not-found", "Unknown item");
    const at = now().toISOString();
    const next: IntelItem = { ...item };
    const touched: string[] = [];
    const set = <K extends keyof IntelItem>(k: K, val: IntelItem[K]): void => { if (JSON.stringify(next[k]) !== JSON.stringify(val)) { next[k] = val; touched.push(k); } };
    if (v.title !== undefined) set("title", v.title);
    if (v.detail !== undefined) set("detail", v.detail);
    if (v.status !== undefined) set("status", v.status);
    if (v.evidenceState !== undefined) set("evidenceState", v.evidenceState);
    if (v.owner !== undefined) set("owner", v.owner);
    if (v.dueDate !== undefined) set("dueDate", v.dueDate);
    if (v.acceptance !== undefined) set("acceptance", v.acceptance);
    if (v.locked !== undefined) set("locked", v.locked);
    if (v.readinessReached !== undefined) set("readinessReached", v.readinessReached);
    if (v.lane !== undefined) set("lane", v.lane);
    if (v.goal !== undefined) set("goal", v.goal);
    if (v.confirm || touched.length) set("basis", "confirmed" as Basis);
    if (!touched.length) return projectIntel(item.projectId);
    // A new goal is a new path: the "not right" count starts again.
    if (touched.includes("goal")) next.reopenCount = 0;
    stampVerified(item, next, at);
    next.updatedAt = at;
    store.tx(() => {
      store.updateItem(next);
      store.addChange({ projectId: item.projectId, kind: "human_edit", summary: `Edited "${item.title}": ${touched.join(", ")}`, itemId: id, sources: ["human"] }, at);
      if (next.status === "done" && item.status !== "done") store.addChange({ projectId: item.projectId, kind: "item_completed", summary: `"${item.title}" marked done by you (evidence: ${next.evidenceState})`, itemId: id, sources: ["human"] }, at);
    });
    refresh(item.projectId, "human edit");
    return projectIntel(item.projectId);
  }

  const FIELD_CHECK: Record<string, (v: unknown) => boolean> = {
    status: (v) => ITEM_STATUSES.includes(v as ItemStatus), evidenceState: (v) => EVIDENCE_STATES.includes(v as EvidenceState),
    owner: (v) => OWNERS.includes(v as Owner), dueDate: (v) => v === null || (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v)),
    basis: (v) => v === "confirmed" || v === "inferred", locked: (v) => typeof v === "boolean", title: (v) => typeof v === "string" && v.length > 0 && v.length <= 300,
    detail: (v) => v === null || typeof v === "string", acceptance: (v) => Array.isArray(v) && v.every((x) => typeof x === "string"),
  };

  /** Checks one proposal can be resolved; throws IntelError otherwise. */
  function pendingProposal(id: string, accept: boolean, lane?: Lane): Proposal {
    const p = store.proposal(id);
    if (!p) throw new IntelError("not-found", "Unknown proposal");
    if (lane !== undefined && (!accept || p.kind !== "new_requirement" || !LANES.includes(lane))) throw new IntelError("invalid", "A lane can only be chosen when accepting a new requirement");
    if (p.status !== "pending") throw new IntelError("conflict", "Proposal already resolved");
    return p;
  }
  /** The write for one proposal. Call inside store.tx. */
  function resolveOne(p: Proposal, accept: boolean, note: string | null, at: string, lane?: Lane): void {
    if (accept) apply(p, at, lane ?? null);
    else if (p.kind === "new_commitment" && p.itemId) {
      const it = store.item(p.itemId);
      if (it && it.basis === "inferred" && !it.locked) store.updateItem({ ...it, status: "dropped", updatedAt: at });
    }
    store.resolveProposal(p.id, accept ? "accepted" : "rejected", note, at);
    store.addChange({ projectId: p.projectId, kind: "proposal_resolved", summary: `${accept ? "Accepted" : "Rejected"}: ${p.summary}${note ? ` (${note})` : ""}`, itemId: p.itemId, sources: ["human"] }, at);
  }
  function afterReject(p: Proposal, accept: boolean): void {
    if (!accept && p.kind === "new_commitment") {
      const ids = p.provenance.filter((x) => x.sourceKind === "meeting" && x.sourceId !== null).map((x) => String(x.sourceId));
      try { if (ids.length) options.onCommitmentRejected?.(ids); } catch { /* the reject already happened */ }
    }
  }

  function resolveProposal(id: string, accept: boolean, note: string | null, lane?: Lane): FocusState {
    const p = pendingProposal(id, accept, lane);
    const at = now().toISOString();
    store.tx(() => resolveOne(p, accept, note, at, lane));
    afterReject(p, accept);
    refresh(p.projectId, `proposal ${accept ? "accepted" : "rejected"}`);
    return focus();
  }

  /** Resolves several proposals in one transaction: all of them, or none when any is unknown or already resolved. */
  function resolveProposals(ids: string[], accept: boolean, note: string | null): FocusState {
    const unique = [...new Set(ids)].sort();
    if (!unique.length) throw new IntelError("invalid", "No proposals given");
    const ps = unique.map((id) => pendingProposal(id, accept));
    const at = now().toISOString();
    store.tx(() => { for (const p of ps) resolveOne(p, accept, note, at); });
    for (const p of ps) afterReject(p, accept);
    refresh(ps[0]?.projectId ?? "", `${ps.length} proposals ${accept ? "accepted" : "rejected"}`);
    return focus();
  }

  function apply(p: Proposal, at: string, lane: Lane | null): void {
    const patch = p.patch;
    const op = patch.op;
    if (op === "set_outcome" && typeof patch.desiredOutcome === "string" && Array.isArray(patch.acceptanceCriteria)) {
      const prev = store.outcome(p.projectId);
      store.saveOutcome({ projectId: p.projectId, desiredOutcome: patch.desiredOutcome, acceptanceCriteria: patch.acceptanceCriteria.filter((x): x is string => typeof x === "string"),
        stageOverride: prev?.stageOverride ?? null, basis: "confirmed", locked: prev?.locked ?? false, provenance: [...p.provenance, humanProv("Accepted by you")].slice(-10), updatedAt: at,
        ...deliveryFields(prev, at) });
    } else if (op === "create_item" && p.itemId && patch.item && typeof patch.item === "object") {
      const src = patch.item as Record<string, unknown>;
      if (store.item(p.itemId)) return;
      const kind = ITEM_KINDS.includes(src.kind as ItemKind) ? (src.kind as ItemKind) : "requirement";
      store.insertItem({
        id: p.itemId, projectId: p.projectId, kind, title: String(src.title ?? p.summary), detail: typeof src.detail === "string" ? src.detail : null, basis: "confirmed",
        status: "open", evidenceState: "not_implemented", readinessTarget: "usable_by_client", readinessReached: null, owner: OWNERS.includes(src.owner as Owner) ? (src.owner as Owner) : "unknown",
        dueDate: typeof src.dueDate === "string" ? src.dueDate : null, acceptance: Array.isArray(src.acceptance) ? src.acceptance.filter((x): x is string => typeof x === "string") : [],
        dependsOn: [], locked: false, provenance: [...p.provenance, humanProv("Accepted by you")], lastSupportedAt: at, createdAt: at, updatedAt: at,
        lane, goal: null, verifiedAt: null, sentAt: null, reopenCount: 0,
      }, String(src.title ?? p.summary));
    } else if (op === "update_item" && typeof patch.itemId === "string" && patch.fields && typeof patch.fields === "object") {
      const item = store.item(patch.itemId);
      if (!item) return;
      const next: Record<string, unknown> = { ...item };
      for (const [k, v] of Object.entries(patch.fields as Record<string, unknown>)) if (FIELD_CHECK[k]?.(v)) next[k] = v;
      const merged: IntelItem = { ...(next as IntelItem), basis: "confirmed", updatedAt: at };
      stampVerified(item, merged, at);
      store.updateItem(merged);
      if ((patch.fields as Record<string, unknown>).status === "done") store.addChange({ projectId: p.projectId, kind: "item_completed", summary: `"${item.title}" marked done by you`, itemId: item.id, sources: ["human"] }, at);
    }
  }

  // ---- delivery: schedule, steps, verification and the copy list ------------------------------------------

  function saveDelivery(projectId: string, o: StoredOutcome, change: Partial<StoredOutcome>, summary: string, kind: ChangeEntry["kind"] = "human_edit"): ProjectIntel {
    const at = now().toISOString();
    store.tx(() => {
      store.saveOutcome({ ...o, ...change, updatedAt: at });
      store.addChange({ projectId, kind, summary, sources: ["human"] }, at);
    });
    refresh(projectId, "delivery edit");
    return projectIntel(projectId);
  }

  function setSchedule(projectId: string, v: { targetDate?: string | null; startDate?: string | null }): ProjectIntel {
    const o = confirmedOutcome(projectId);
    const targetDate = v.targetDate === undefined ? o.targetDate : v.targetDate;
    const startDate = v.startDate === undefined ? o.startDate : v.startDate;
    if (targetDate === o.targetDate && startDate === o.startDate) return projectIntel(projectId);
    const parts = [targetDate !== o.targetDate ? (targetDate ? `target date ${targetDate}` : "target date cleared") : null,
      startDate !== o.startDate ? (startDate ? `start date ${startDate}` : "start date cleared") : null].filter(Boolean);
    return saveDelivery(projectId, o, { targetDate, startDate }, `Schedule edited: ${parts.join(", ")}`);
  }

  const STEP_FIELD = { live: "liveAt", using: "usingAt", signed_off: "signedOffAt" } as const satisfies Record<MarkableStep, keyof StoredOutcome>;
  const STEP_TEXT: Record<MarkableStep, string> = { live: "Live", using: "Client using it", signed_off: "Signed off" };

  function setStep(projectId: string, step: MarkableStep, reached: boolean): ProjectIntel {
    const o = confirmedOutcome(projectId);
    const field = STEP_FIELD[step];
    if (!!o[field] === reached) return projectIntel(projectId);
    const change: Partial<StoredOutcome> = {};
    change[field] = reached ? now().toISOString() : null;
    return saveDelivery(projectId, o, change,
      `${STEP_TEXT[step]} ${reached ? "marked reached" : "unmarked"} by you`, reached ? "item_completed" : "human_edit");
  }

  function markDemo(projectId: string): ProjectIntel {
    const o = confirmedOutcome(projectId);
    return saveDelivery(projectId, o, { lastDemoAt: now().toISOString() }, "Latest work shown to the client");
  }

  /** Copying is sending. Every id must be this project's build work, or nothing changes (authorised at the data layer). */
  function markSent(projectId: string, itemIds: string[], sent: boolean): ProjectIntel {
    if (!knownProject(projectId)) throw new IntelError("not-found", "Unknown project");
    const ids = [...new Set(itemIds)].sort();
    const items = ids.map((id) => store.item(id));
    const valid = items.filter((i): i is IntelItem => !!i && i.projectId === projectId && isWorkKind(i.kind));
    if (!ids.length || valid.length !== ids.length) throw new IntelError("invalid", "Every task must be build work in this project");
    const changing = valid.filter((i) => !!i.sentAt !== sent);
    if (!changing.length) return projectIntel(projectId);
    const at = now().toISOString();
    store.tx(() => {
      for (const i of changing) store.updateItem({ ...i, sentAt: sent ? at : null, updatedAt: at });
      const only = changing.length === 1 ? changing[0] : undefined;
      store.addChange({ projectId, kind: "human_edit", itemId: only?.id ?? null, sources: ["human"],
        summary: sent ? `Copied for EZcoder: ${only ? `"${only.title}"` : `${changing.length} tasks`}` : `Put back in the task list: ${only ? `"${only.title}"` : `${changing.length} tasks`}` }, at);
    });
    refresh(projectId, sent ? "tasks copied" : "tasks put back");
    return projectIntel(projectId);
  }

  function verifyItem(id: string): ProjectIntel {
    const item = store.item(id);
    if (!item) throw new IntelError("not-found", "Unknown item");
    if (item.evidenceState === "verified" && item.status === "done") return projectIntel(item.projectId);
    const at = now().toISOString();
    store.tx(() => {
      store.updateItem({ ...item, evidenceState: "verified", status: "done", basis: "confirmed", verifiedAt: at, readinessReached: item.readinessReached ?? "code_complete", updatedAt: at });
      store.addChange({ projectId: item.projectId, kind: "item_completed", summary: `"${item.title}" verified by you`, itemId: id, sources: ["human"] }, at);
    });
    refresh(item.projectId, "item verified");
    return projectIntel(item.projectId);
  }

  function reopenItem(id: string, note: string | null): ProjectIntel {
    const item = store.item(id);
    if (!item) throw new IntelError("not-found", "Unknown item");
    const at = now().toISOString();
    store.tx(() => {
      store.updateItem({ ...item, evidenceState: "not_implemented", status: "open", basis: "confirmed", verifiedAt: null, sentAt: null, reopenCount: item.reopenCount + 1, updatedAt: at });
      store.addChange({ projectId: item.projectId, kind: "human_edit", summary: `"${item.title}" is not right yet${note ? `: ${note}` : ""}`, itemId: id, sources: ["human"] }, at);
    });
    refresh(item.projectId, "item reopened");
    return projectIntel(item.projectId);
  }

  /** Adds ticked agreement lines as confirmed finish-line requirements. Existing items are skipped and counted. */
  function addFinishLineItems(projectId: string, entries: FinishLineInput[], acceptance: string[] = []): { added: number; skipped: number; intel: ProjectIntel } {
    if (!knownProject(projectId)) throw new IntelError("not-found", "Unknown project");
    if (!entries.length) throw new IntelError("invalid", "Nothing to add");
    const o = store.outcome(projectId);
    if (acceptance.length && !o) throw new IntelError("conflict", "Confirm the finish line first to add acceptance lines");
    const at = now().toISOString();
    const seen = new Set<string>();
    let added = 0;
    let skipped = 0;
    store.tx(() => {
      for (const e of entries) {
        const id = itemId(projectId, "requirement", e.title);
        if (seen.has(id) || store.item(id)) { skipped += 1; continue; }
        seen.add(id);
        store.insertItem({
          id, projectId, kind: "requirement", title: e.title, detail: e.detail ?? null, basis: "confirmed", status: "open", evidenceState: "not_implemented",
          readinessTarget: "usable_by_client", readinessReached: null, owner: "me", dueDate: null, acceptance: e.acceptance ?? [], dependsOn: [], locked: false,
          provenance: [humanProv("From your agreement")], lastSupportedAt: at, createdAt: at, updatedAt: at,
          lane: "finish_line", goal: e.goal ?? null, verifiedAt: null, sentAt: null, reopenCount: 0,
        }, e.title);
        added += 1;
      }
      const criteria = o ? [...o.acceptanceCriteria] : [];
      for (const line of acceptance) if (criteria.length < MAX_ACCEPTANCE_CRITERIA && !criteria.some((c) => c.trim().toLowerCase() === line.trim().toLowerCase())) criteria.push(line.trim());
      if (o && criteria.length !== o.acceptanceCriteria.length) store.saveOutcome({ ...o, acceptanceCriteria: criteria, updatedAt: at });
      if (added || (o && criteria.length !== o.acceptanceCriteria.length)) {
        store.addChange({ projectId, kind: "human_edit", sources: ["human"],
          summary: `Added ${added} finish-line item${added === 1 ? "" : "s"} from your agreement${skipped ? ` (${skipped} already there)` : ""}` }, at);
      }
    });
    refresh(projectId, "agreement imported");
    return { added, skipped, intel: projectIntel(projectId) };
  }

  // ---- direction: what you told DAVE ---------------------------------------------------------------------

  function readDirection(projectId: string, items: IntelItem[] = store.items(projectId)): ProjectDirection {
    const d = directions.get(projectId);
    return {
      projectId, paidWhen: d?.paidWhen ?? null, priority: d?.priority ?? null,
      focusItemIds: d ? liveFocus(projectId, d.focusItemIds, items) : [],
      notes: directions.notes(projectId, DIRECTION_NOTES_SHOWN), updatedAt: d?.updatedAt ?? null,
    };
  }
  function direction(projectId: string): ProjectDirection {
    if (!knownProject(projectId)) throw new IntelError("not-found", "Unknown project");
    return readDirection(projectId);
  }
  const short = (s: string, n = 120): string => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

  function setDirection(projectId: string, patch: DirectionPatch): ProjectIntel {
    if (!knownProject(projectId)) throw new IntelError("not-found", "Unknown project");
    const items = store.items(projectId);
    const prev = directions.get(projectId);
    const cur = { paidWhen: prev?.paidWhen ?? null, priority: prev?.priority ?? null, focusItemIds: prev ? liveFocus(projectId, prev.focusItemIds, items) : [] };
    const next = { ...cur };
    if (patch.priority !== undefined) {
      const v = patch.priority;
      if (v !== null && (!Number.isInteger(v) || v < PRIORITY_MIN || v > PRIORITY_MAX)) throw new IntelError("invalid", `Priority must be a whole number from ${PRIORITY_MIN} to ${PRIORITY_MAX}`);
      next.priority = v;
    }
    if (patch.paidWhen !== undefined) {
      const v = patch.paidWhen === null ? "" : patch.paidWhen.trim();
      if (v.length > DIRECTION_NOTE_MAX_CHARS) throw new IntelError("invalid", `"Paid when" is longer than ${DIRECTION_NOTE_MAX_CHARS} characters`);
      next.paidWhen = v || null;
    }
    if (patch.focusItemIds !== undefined) {
      const ids = [...new Set(patch.focusItemIds)];
      if (ids.length > MAX_FOCUS_ITEMS) throw new IntelError("invalid", `At most ${MAX_FOCUS_ITEMS} items can matter most`);
      const mine = new Set(items.map((i) => i.id));
      if (ids.some((id) => !mine.has(id))) throw new IntelError("invalid", "Every focus item must belong to this project");
      next.focusItemIds = ids;
    }
    const parts: string[] = [];
    if (next.priority !== cur.priority) parts.push(next.priority === null ? "Direction: priority cleared" : `Direction: priority set to ${next.priority}`);
    if (next.paidWhen !== cur.paidWhen) parts.push(next.paidWhen === null ? "Direction: paid when cleared" : `Direction: paid when ${short(next.paidWhen)}`);
    if (JSON.stringify(next.focusItemIds) !== JSON.stringify(cur.focusItemIds)) {
      const titles = next.focusItemIds.map((id) => items.find((i) => i.id === id)?.title ?? id);
      parts.push(titles.length ? `Direction: matters most now: ${short(titles.join("; "))}` : "Direction: matters most now cleared");
    }
    if (!parts.length) return projectIntel(projectId);
    const at = now().toISOString();
    store.tx(() => {
      directions.save({ projectId, ...next, updatedAt: at });
      for (const summary of parts) store.addChange({ projectId, kind: "human_edit", summary, sources: ["human"] }, at);
    });
    refresh(projectId, "direction change");
    return projectIntel(projectId);
  }

  function addDirectionNote(projectId: string | null, text: string, source: DirectionNote["source"]): DirectionNote {
    if (projectId !== null && !knownProject(projectId)) throw new IntelError("not-found", "Unknown project");
    if (source !== "voice" && source !== "ui") throw new IntelError("invalid", "Unknown note source");
    const t = typeof text === "string" ? text.trim() : "";
    if (!t) throw new IntelError("invalid", "The note is empty");
    if (t.length > DIRECTION_NOTE_MAX_CHARS) throw new IntelError("invalid", `Notes are at most ${DIRECTION_NOTE_MAX_CHARS} characters`);
    const at = now().toISOString();
    let note: DirectionNote | undefined;
    store.tx(() => {
      note = directions.addNote(projectId, t, source, at);
      store.addChange({ projectId, kind: "human_edit", summary: `Direction: noted ${short(t)}`, sources: [source === "voice" ? "voice" : "human"] }, at);
    });
    if (!note) throw new Error("note not stored");
    if (projectId) refresh(projectId, "direction note");
    return note;
  }

  function deleteDirectionNote(id: string): void {
    const n = directions.note(id);
    if (!n) throw new IntelError("not-found", "Unknown note");
    const at = now().toISOString();
    store.tx(() => {
      directions.deleteNote(id);
      store.addChange({ projectId: n.projectId, kind: "human_edit", summary: `Direction: note removed: ${short(n.text)}`, sources: ["human"] }, at);
    });
    if (n.projectId) refresh(n.projectId, "direction note removed");
  }

  function directionNotes(projectId: string | null | "all", limit: number): DirectionNote[] {
    return directions.notes(projectId, Math.min(Math.max(0, Math.floor(limit)), 1000));
  }

  const directionApi = { direction, setDirection, addDirectionNote, deleteDirectionNote, directionNotes } satisfies DirectionApi;

  function brief(objectiveId: string): string | null {
    const { queue, byProject } = compute();
    const all = [...queue, ...[...byProject.values()].flatMap((r) => r.others)];
    return all.find((o) => o.id === objectiveId)?.brief ?? null;
  }
  /** Every ranked objective (top picks and supporting work), each once. Reads only. */
  function objectives(): Objective[] {
    const { queue, byProject } = compute();
    const seen = new Set<string>();
    return [...queue, ...[...byProject.values()].flatMap((r) => [...(r.objective ? [r.objective] : []), ...r.others])].filter((o) => !seen.has(o.id) && !!seen.add(o.id));
  }
  /** Projects from the latest scan, with their canonical path (the shared project key). */
  function portfolioProjects(): { id: string; name: string; path: string; hidden: boolean; exists: boolean }[] {
    return allProjects().map((p) => ({ id: p.id, name: p.name, path: p.canonicalPath, hidden: p.override.hidden, exists: p.exists }));
  }
  function objectiveExists(objectiveId: string): boolean {
    const { queue, byProject } = compute();
    return [...queue, ...[...byProject.values()].flatMap((r) => r.others)].some((o) => o.id === objectiveId);
  }

  /** Periodic freshness check. Only the server entry starts it (never tests). */
  function startScheduler(): void {
    if (timer) return;
    timer = setInterval(() => { void reconcile().catch(() => undefined); }, options.intervalMs ?? 15 * 60_000);
    timer.unref();
  }
  function close(): void { if (timer) { clearInterval(timer); timer = null; } }

  return {
    store, reconcile, reconcileSync, fileBrief, focus, projectIntel, putOutcome, addItem, patchItem, resolveProposal, resolveProposals, brief, objectives, portfolioProjects, objectiveExists, knownProject, startScheduler, close, sourceHealth, gather,
    deliveryInput, setSchedule, setStep, markDemo, markSent, verifyItem, reopenItem, addFinishLineItems,
    ...directionApi,
  };
}
export type IntelService = ReturnType<typeof intelService>;
export type { ChangeEntry };
