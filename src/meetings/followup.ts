import { createHash } from 'node:crypto';
import type { Db } from '../db/index.ts';
import type { DatedCommit } from '../adapters/git.ts';
import { retainedTasks } from '../model/task-policy.ts';
import type { PortfolioProject } from '../shared/types.ts';

/**
 * Local, read-only work evidence for a project's meeting overview. The 6-hourly "Looks done?" follow-up check that
 * used to send this to the model is retired (docs/channels.md): nothing here calls a model or writes anything.
 */
const MAX_EVIDENCE = 40;

export type EvidenceKind = 'commit' | 'run' | 'milestone' | 'task';
export type Evidence = { id: string; kind: EvidenceKind; at: string; title: string };

export type EvidenceDeps = {
  db: Db;
  /** Dated commit subjects for a project folder (one fixed read-only git command). */
  commits: (projectPath: string) => Promise<DatedCommit[]>;
};

const hash = (value: string): string => createHash('sha256').update(value).digest('hex');
const clip = (value: string, max: number): string => {
  const clean = value.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  return clean.length <= max ? clean : `${clean.slice(0, max - 1)}…`;
};

export async function gatherEvidence(deps: EvidenceDeps, project: PortfolioProject, since: string): Promise<Evidence[]> {
  const after = (at: string | null | undefined): at is string => !!at && Number.isFinite(Date.parse(at)) && Date.parse(at) > Date.parse(since);
  const out: Evidence[] = [];
  for (const c of await deps.commits(project.canonicalPath)) {
    if (after(c.at)) out.push({ id: `commit:${hash(`${c.at}\0${c.subject}`).slice(0, 16)}`, kind: 'commit', at: c.at, title: clip(c.subject, 200) });
  }
  const runs = deps.db.prepare(`SELECT id, title, updated_at FROM agent_runs WHERE project_id = ? AND status = 'accepted' AND updated_at > ?
    ORDER BY updated_at DESC LIMIT ?`).all(project.id, since, MAX_EVIDENCE) as { id: string; title: string; updated_at: string }[];
  for (const r of runs) if (after(r.updated_at)) out.push({ id: `run:${r.id}`, kind: 'run', at: r.updated_at, title: clip(r.title, 200) });
  const milestones = deps.db.prepare(`SELECT id, definition_json, completed_at FROM delivery_milestones
    WHERE project_id = ? AND status = 'reported-complete' AND completed_at > ? ORDER BY completed_at DESC LIMIT ?`)
    .all(project.id, since, MAX_EVIDENCE) as { id: string; definition_json: string; completed_at: string }[];
  for (const m of milestones) {
    let title = '';
    try { title = String((JSON.parse(m.definition_json) as { title?: unknown }).title ?? ''); } catch { title = ''; }
    if (title && after(m.completed_at)) out.push({ id: `milestone:${m.id}`, kind: 'milestone', at: m.completed_at, title: clip(title, 200) });
  }
  // EZ Coder's own task list stays out, as everywhere in DAVE.
  for (const t of retainedTasks(project.tasks)) {
    if (t.status === 'done' && t.source.startsWith('ezboss') && after(t.updatedAt)) {
      out.push({ id: `task:${hash(`${t.source}\0${t.id}`).slice(0, 16)}`, kind: 'task', at: t.updatedAt ?? '', title: clip(t.title, 200) });
    }
  }
  return out.sort((a, b) => b.at.localeCompare(a.at) || a.id.localeCompare(b.id)).slice(0, MAX_EVIDENCE);
}
