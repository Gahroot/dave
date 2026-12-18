import type { Db } from '../db/index.ts';
import { readEvents, readHealth } from '../work/store.ts';
import { projectBriefs, type Filing, type DailyInput } from './daily.ts';
import type { SourceHealth } from './types.ts';

export function coverage(db: Db, now: Date, sources: SourceHealth[]) {
  const m = sources.find(s => s.source === 'fathom');
  const w = readHealth(db,'ezcoder');
  const warnings: string[] = [];
  if (m?.state !== 'ok' || !m.lastSyncAt || now.getTime()-Date.parse(m.lastSyncAt) > 30*60_000) warnings.push('Recent meetings could not be checked.');
  if (w.state !== 'ok' || !w.lastRunAt || now.getTime()-Date.parse(w.lastRunAt) > 5*60_000) warnings.push('Recent EZCODER results could not be checked.');
  if (sources.some(s => s.source === 'git' && s.state !== 'ok')) warnings.push('Some project scans are missing or stale.');
  return warnings;
}

export function readBriefs(db: Db, p: Omit<DailyInput,'events'|'filings'|'skipped'>) {
  const filings = db.prepare(`SELECT f.item_id itemId, batch, handed, gap, reviewed FROM brief_filing f
    JOIN intel_items i ON i.id=f.item_id WHERE i.project_id=?`).all(p.projectId) as Filing[];
  const skipped = db.prepare(`SELECT objective_id FROM recommendation_skips WHERE project_id=? AND (until IS NULL OR until>?)`).all(p.projectId,p.now.toISOString());
  return projectBriefs({...p, filings, events:readEvents(db,{projectId:p.projectId,limit:100}),
    skipped:p.objectives?.filter(o => skipped.some(r => r.objective_id === o.id)).flatMap(o => o.targetItemIds)});
}
