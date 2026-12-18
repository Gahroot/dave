import type { Db } from "../db/index.ts";
import type { IntelService } from "../intel/service.ts";
import { hash } from "../intel/store.ts";
import type { IntelItem, Objective } from "../intel/types.ts";
import type { SourcePaths } from "../shared/paths.ts";
import { assessProgress } from "./assess.ts";
import { scanEzcoderRuns } from "./ezcoder-runs.ts";
import { scanGit, type RunGitFn } from "./git-events.ts";
import { defaultRunGh, scanGithub, type RunGhFn } from "./github.ts";
import { linkEvent } from "./link.ts";
import { evidenceSummary, readPlayEvidence, suggestPromisesFromPlay, workOutcomeOf, type PlayEvidence, type PlayEvidenceFile } from "./play-evidence.ts";
import {
  getCursor, hasEvent, insertEvent, readEvents, readHealth, readProgress, readSettings, readWorkEvidence, setCursor, writeHealth, writeProgress, writeSettings,
  type WorkQuery,
} from "./store.ts";
import type { NewWorkEvent, ProgressReport, WorkEvent, WorkEvidence, WorkPollResult, WorkSettingsView, WorkSourceHealth } from "./types.ts";
import { projectForCwd, type WorkProject } from "./worktree.ts";

import { watchWorkChanges } from '../adapters/work-changes.ts';
export const POLL_MS = 60_000;
export const GITHUB_EVERY_MS = 10 * 60_000;

export type WorkServiceOptions = {
  db: Db;
  paths: SourcePaths;
  intel: Pick<IntelService, "reconcile" | "store" | "projectIntel">;
  /** Active, non-hidden projects. */
  projects: () => WorkProject[];
  now?: () => Date;
  runGh?: RunGhFn;
  runGitFn?: RunGitFn;
  /** Test override for the EZ Coder sessions folder. */
  ezcoderSessionsDir?: string;
  /**
   * The project and target items behind a DAVE objective id (Play evidence carries `source.proposalId`). Without it,
   * Play evidence links through the recommendation log and the objectives DAVE currently shows.
   */
  resolveObjective?: (objectiveId: string) => { projectId: string; itemIds: string[] } | null;
  /** Every non-hidden project DAVE knows (any tier). Play evidence maps to these; only `projects` are scanned. */
  knownProjects?: () => WorkProject[];
};

export type WorkService = {
  poll(signal?: AbortSignal): Promise<WorkPollResult>;
  workEvidence(projectId: string): WorkEvidence[];
  progress(query: WorkQuery): ProgressReport[];
  events(query: WorkQuery): WorkEvent[];
  settings(): WorkSettingsView;
  setSettings(input: { github: boolean }): WorkSettingsView;
  onProgress(listener: (r: ProgressReport) => void): () => void;
  /** EZ Coder Play's exported evidence, read-only, newest first. */
  playWork(): Promise<PlayEvidence[]>;
  /** The Play evidence as of the last poll or playWork() read (synchronous, for prepared actions). */
  playSnapshot(): PlayEvidence[];
  start(): void;
  close(): void;
};

/**
 * The completion loop: watches EZ Coder runs, EZ Coder Play's coder sessions and evidence export, local commits and
 * (opt-in) merged PRs, links each to the plan, lets
 * intel reconcile, and writes a progress report per event. It only reads and records; it never starts work.
 */
export function createWorkService(opts: WorkServiceOptions): WorkService {
  const { db } = opts;
  const now = opts.now ?? (() => new Date());
  const paths: SourcePaths = opts.ezcoderSessionsDir ? { ...opts.paths, ezcoder: { ...opts.paths.ezcoder, sessions: opts.ezcoderSessionsDir } } : opts.paths;
  const runGh = opts.runGh ?? defaultRunGh;
  const listeners = new Set<(r: ProgressReport) => void>();
  let timer: ReturnType<typeof setInterval> | null = null;
  let running: Promise<WorkPollResult> | null = null;
  let controller: AbortController | null = null;

  const health = (h: WorkSourceHealth): void => writeHealth(db, h, h.lastRunAt ?? now().toISOString());

  function objectives(projectId: string): Objective[] {
    try {
      const pi = opts.intel.projectIntel(projectId);
      return [...(pi.objective ? [pi.objective] : []), ...pi.otherActions];
    } catch { return []; }
  }
  const brief = (o: Objective | undefined): { id: string; title: string } | null => (o ? { id: o.id, title: o.objective } : null);
  const items = (projectId: string): IntelItem[] => { try { return opts.intel.store.items(projectId); } catch { return []; } };

  async function collect(projects: WorkProject[], at: string, signal?: AbortSignal): Promise<NewWorkEvent[]> {
    const out: NewWorkEvent[] = [];
    // A session can finish before a project's next deep scan. Map against all visible checkouts.
    const playProjects = withKnownProjects(projects);
    try {
      for (const r of await scanEzcoderRuns(db, paths, at, signal)) {
        const p = await projectForCwd(r.cwd, playProjects, paths.home);
        if (!p) continue;
        out.push({ projectId: p.id, source: "ezcoder", ref: `${r.sessionId}:${r.generation}`, kind: "run_finished", outcome: r.outcome, title: r.title, summary: r.summary, at: r.at, marker: r.marker });
      }
      health({ source: "ezcoder", state: "ok", lastRunAt: at, detail: null });
    } catch (e) {
      if (signal?.aborted) throw e;
      health({ source: "ezcoder", state: "degraded", lastRunAt: at, detail: "Could not read EZ Coder sessions" });
    }
    // EZ Coder Play: coder sessions (same transcript format, markers in the prompt) and the evidence export.
    // Play works on projects DAVE proposed, which need not be in today's active tier: map them against every known
    // project (reading only Play's own files, never scanning those repos).
    const playEvidence = new Map<string, PlayEvidence>();
    try {
      for (const r of await scanEzcoderRuns(db, { ...paths, ezcoder: { ...paths.ezcoder, sessions: paths.ezcoder.playSessions } }, at, signal, "play-sessions")) {
        const p = await projectForCwd(r.cwd, playProjects, paths.home);
        if (!p) continue;
        out.push({ projectId: p.id, source: "ezcoder", ref: `play-session:${r.sessionId}:${r.generation}`, kind: "run_finished", outcome: r.outcome, title: r.title, summary: r.summary, at: r.at, marker: r.marker });
      }
      for (const f of await changedPlayEvidence()) {
        const e = f.evidence;
        const outcome = workOutcomeOf(e.state);
        if (!outcome) continue;
        const resolved = e.proposalId ? safeResolve(e.proposalId) : null;
        const primary = (resolved && playProjects.find((p) => p.id === resolved.projectId)) ?? await firstJobProject(e, playProjects);
        if (!primary) continue;
        const ref = `play:${e.objectiveId}:${e.state}`;
        playEvidence.set(hash("work", "ezcoder", primary.id, ref), e);
        out.push({ projectId: primary.id, source: "ezcoder", ref, kind: "run_finished", outcome, title: cleanTitle(e), summary: evidenceSummary(e), at: e.updatedAt,
          marker: { objectiveId: e.proposalId, itemIds: resolved?.itemIds ?? [] } });
      }
    } catch (e) {
      if (signal?.aborted) throw e;
    }
    pendingPlay = playEvidence;
    try {
      const g = await scanGit(db, projects, at, opts.runGitFn, signal);
      out.push(...g.events);
      health({ source: "git", state: g.failures ? "degraded" : "ok", lastRunAt: at, detail: g.failures ? `${g.failures} project(s) could not be read` : null });
    } catch (e) {
      if (signal?.aborted) throw e;
      health({ source: "git", state: "degraded", lastRunAt: at, detail: "Could not read local git history" });
    }
    if (readSettings(db).githubEnabled) {
      const last = getCursor(db, "github-run", "last");
      if (!last || now().getTime() - Date.parse(last) >= GITHUB_EVERY_MS) {
        setCursor(db, "github-run", "last", at, at);
        try {
          const g = await scanGithub(db, projects, at, runGh, signal);
          out.push(...g.events);
          health({ source: "github", state: g.failures ? "degraded" : "ok", lastRunAt: at, detail: g.failures ? (g.error ?? "gh failed") : g.checked ? null : "No GitHub projects found" });
        } catch {
          health({ source: "github", state: "degraded", lastRunAt: at, detail: "Could not check GitHub" });
        }
      }
    }
    return out;
  }

  /** The active projects plus every other project DAVE knows (not hidden by the owner). */
  function withKnownProjects(active: WorkProject[]): WorkProject[] {
    let known: WorkProject[] = [];
    try { known = (opts.knownProjects ?? (() => []))(); } catch { known = []; }
    const ids = new Set(active.map((p) => p.id));
    return [...active, ...known.filter((p) => !ids.has(p.id))];
  }

  let pendingPlay = new Map<string, PlayEvidence>();
  let lastPlay: PlayEvidence[] = [];
  const safeResolve = (id: string) => { try { return opts.resolveObjective?.(id) ?? null; } catch { return null; } };
  const cleanTitle = (e: PlayEvidence): string => `EZ Coder Play objective ${e.state}: ${e.jobs.length} job(s)`;
  async function firstJobProject(e: PlayEvidence, projects: WorkProject[]): Promise<WorkProject | null> {
    for (const j of e.jobs) { const p = await projectForCwd(j.project, projects, paths.home); if (p) return p; }
    return null;
  }
  /** Evidence files whose size or mtime changed since the last poll. */
  async function changedPlayEvidence(): Promise<PlayEvidenceFile[]> {
    const files = await readPlayEvidence(paths.ezcoder.playEvidence);
    lastPlay = files.map((f) => f.evidence);
    const changed = files.filter((f) => getCursor(db, "play-evidence", f.file) !== `${f.size}:${f.mtimeMs}`);
    const at = now().toISOString();
    for (const f of changed) setCursor(db, "play-evidence", f.file, `${f.size}:${f.mtimeMs}`, at);
    return changed;
  }

  async function pollOnce(signal?: AbortSignal): Promise<WorkPollResult> {
    const at = now().toISOString();
    const projects = opts.projects();
    if (!projects.length && !withKnownProjects(projects).length) return {events:0,reports:0,projects:0};
    const names = new Map(projects.map((p) => [p.id, p.name]));
    const found = await collect(projects, at, signal);
    const byProject = new Map<string, { id: string; e: NewWorkEvent }[]>();
    const seen = new Set<string>();
    for (const e of found) {
      const id = hash("work", e.source, e.projectId, e.ref);
      if (seen.has(id) || hasEvent(db, id)) continue;
      seen.add(id);
      byProject.set(e.projectId, [...(byProject.get(e.projectId) ?? []), { id, e }]);
    }
    let events = 0, reports = 0;
    for (const projectId of [...byProject.keys()].sort()) {
      const list = (byProject.get(projectId) ?? []).sort((a, b) => a.e.at.localeCompare(b.e.at) || a.id.localeCompare(b.id));
      const before = items(projectId);
      const objs = objectives(projectId);
      const nextBefore = brief(objs[0]);
      const stored: WorkEvent[] = [];
      for (const { id, e } of list) {
        const l = linkEvent(db, e, before, objs);
        const ev: WorkEvent = { id, projectId, source: e.source, ref: e.ref, kind: e.kind, outcome: e.outcome, title: e.title, summary: e.summary, at: e.at,
          objectiveId: l.objectiveId, itemIds: l.itemIds, link: l.link, observedAt: at };
        if (insertEvent(db, ev)) { stored.push(ev); events++; }
      }
      if (!stored.length) continue;
      try { await opts.intel.reconcile(projectId); } catch { /* reconcile failures leave the plan as it was */ }
      const after = items(projectId);
      // Play reports the objective done: offer "Looks done?" for the promise behind it. Never closes it.
      for (const ev of stored) {
        const play = pendingPlay.get(ev.id);
        if (play) { try { suggestPromisesFromPlay(db, play, after.filter((i) => ev.itemIds.includes(i.id)), at); } catch { /* a suggestion never breaks the loop */ } }
      }
      let plan: { steps: Record<"production_ready" | "live" | "using" | "signed_off", boolean> } | null = null;
      let nextAfter: { id: string; title: string } | null = null;
      try { const pi = opts.intel.projectIntel(projectId); plan = pi.plan.progress; nextAfter = brief(pi.objective ?? undefined); } catch { plan = null; }
      for (const ev of stored) {
        const report = assessProgress({ event: ev, projectName: names.get(projectId) ?? projectId, before, after, plan, nextBefore, nextAfter });
        writeProgress(db, report);
        reports++;
        for (const fn of [...listeners]) { try { fn(report); } catch { /* listeners never break the loop */ } }
      }
    }
    return { events, reports, projects: [...byProject.keys()].length };
  }

  function poll(signal?: AbortSignal): Promise<WorkPollResult> {
    running ??= pollOnce(signal).finally(() => { running = null; });
    return running;
  }

  function settings(): WorkSettingsView {
    const s = readSettings(db);
    const github: WorkSourceHealth = s.githubEnabled ? readHealth(db, "github") : { source: "github", state: "off", lastRunAt: readHealth(db, "github").lastRunAt, detail: "Switched off in Connections" };
    return { ...s, sources: [readHealth(db, "ezcoder"), readHealth(db, "git"), github] };
  }

  return {
    poll,
    workEvidence: (projectId) => readWorkEvidence(db, projectId, now()),
    progress: (q) => readProgress(db, q),
    events: (q) => readEvents(db, q),
    settings,
    setSettings: ({ github }) => { writeSettings(db, github, now().toISOString()); return settings(); },
    onProgress: (fn) => { listeners.add(fn); return () => { listeners.delete(fn); }; },
    playWork: async () => { try { lastPlay = (await readPlayEvidence(paths.ezcoder.playEvidence)).map((f) => f.evidence); return lastPlay; } catch { return []; } },
    playSnapshot: () => lastPlay,
    start() {
      if (timer) return;
      controller = new AbortController();
      const ac = controller;
      const wake = () => {
        const rescan = () => { if (!ac.signal.aborted) void poll(ac.signal).catch(()=>undefined); };
        if (running) void running.then(rescan,rescan); else rescan();
      };
      watchWorkChanges(paths,ac.signal,wake);
      wake();
      timer = setInterval(() => { void poll(ac.signal).catch(() => undefined); }, POLL_MS);
      timer.unref();
    },
    close() {
      if (timer) { clearInterval(timer); timer = null; }
      controller?.abort();
      controller = null;
    },
  };
}
