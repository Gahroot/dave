/** One read model for Focus, a project and voice. Source records are never folded or closed in storage. */
import { requests, triggerMet } from './brief-context.ts';
import { hash, significantTokens } from './store.ts';
import { sanitize } from './proposals.ts';
import { dayNumber, isOpen } from './scope.ts';
import type { IntelItem, Objective } from './types.ts';
import type { MeetingItem } from '../meetings/types.ts';
import type { WorkEvent } from '../work/types.ts';
import type { PlayEvidence } from '../work/play-evidence.ts';
import type { AgentTask } from '../shared/types.ts';

export type Filing = { itemId: string; batch: string | null; handed: string | null; gap: string | null; reviewed: string | null };
export type DailyInput = {
  projectId: string; projectName: string; items: IntelItem[]; meetings: MeetingItem[]; events: WorkEvent[];
  now: Date; priority?: number | null; focus?: string[]; targetDate?: string | null; filings?: Filing[];
  proposals?: import('./types.ts').Proposal[]; objectives?: Objective[]; play?: PlayEvidence[]; tasks?: AgentTask[]; skipped?: string[];
};
export type Move = 'delegate' | 'personal' | 'review' | 'clarify' | 'follow up' | 'waiting' | 'underway' | 'scope changed' | 'verified';
export type DailyBrief = {
  projectId: string; projectName: string; id: string; revision: string; itemIds: string[]; activeIds: string[];
  goal: string; prd: string | null; move: Move; action: string; why: string; due: string | null;
  pending?: {id:string;title:string;proposalId:string}[]; score: number; actionable: boolean; result: string[]; updated: string; grouped: boolean;
};
export type Daily = { lead: DailyBrief | null; urgent: DailyBrief[]; comparison: string; coverage: string[]; briefs: DailyBrief[] };
const unique = (lines: string[]) => [...new Set(lines.filter(Boolean))];
const personal = /^(?:(?:i(?:'ll| will)?|we will|please|to) )?(call|phone|schedule|book|meet|email|deliver|contact|remind|follow up|chase|send|present|demo|sign off|approve|pay|reply)\b/i;
const investigate = /\b(investigate|look into|explore|find out|diagnose|research|assess whether|check whether)\b/i;
const condition = /\b(if|provided that|once|as soon as|after (?:we|they|i|the client))\b/i;
const revision = /\b(instead of|replace|no longer|rather than|correction|revers(?:e|ed)|supersede[sd]?)\b/i;
const dismissed = /\b(cancelled|canceled|cancel the|scrap the|drop the|do not build|no longer needed)\b/i;
const noise = new Set('add build change create fix update allow show make support include keep remove from must should new client user only also when into need work issue check use using'.split(' '));
const words = (text: string) => significantTokens(text).filter(t => t.length >= 3 && !noise.has(t));
const overlap = (a: string[], b: string[]) => a.filter(t => b.includes(t)).length;
const byTime = (a: string, b: string) => Date.parse(a) - Date.parse(b);
const latest = (dates: string[]) => dates.sort(byTime).at(-1) ?? '';
const projectDay = (date: Date) => [date.getFullYear(), String(date.getMonth()+1).padStart(2,'0'), String(date.getDate()).padStart(2,'0')].join('-');

type Part = { i: IntelItem; sources: MeetingItem[]; org: string; label: string; tokens: string[]; solo: boolean; external: boolean; file?: Filing };
function parts(p: DailyInput) {
  const meetings = new Map(p.meetings.filter(m => m.projectId === p.projectId).map(m => [m.id, m]));
  const filing = new Map(p.filings?.map(f => [f.itemId, f]));
  const out: Part[] = [];
  for (const i of p.items) {
    if (i.projectId !== p.projectId || i.status === 'obsolete' || i.status === 'dropped') continue;
    const refs = i.provenance.filter(r => r.sourceKind === 'meeting');
    const sources = refs.flatMap(r => meetings.get(r.sourceId ?? '') ?? []).filter(m => m.strength === 'firm' && m.status !== 'dropped');
    const inferred = i.basis === 'inferred' && !i.locked && !i.provenance.some(r => ['human','delivery-plan'].includes(r.sourceKind));
    if (inferred && refs.length && (!sources.length || sources.every(m => m.status === 'done'))) continue;
    const org = unique(sources.flatMap(m => m.companies.map(c => c.trim().toLowerCase()))).sort().join('|');
    const label = sources.find(m => m.deliverable)?.deliverable || i.title.split(/\s*[:—]\s*/)[0] || i.title;
    const external = i.owner === 'client' || i.owner === 'third_party' || (inferred && i.kind === 'commitment' && sources.length > 0 && sources.every(m => ['client','teammate'].includes(m.speakerRole)));
    const solo = external || personal.test(i.title) || i.kind === 'blocker' || condition.test(i.title) || investigate.test(i.title);
    out.push({ i, sources, org, label, tokens: words(label), external, solo, file: filing.get(i.id) });
  }
  return out.sort((a,b) => byTime(a.i.createdAt,b.i.createdAt) || a.i.id.localeCompare(b.i.id));
}

/** Anchor matching, never transitive connected components: one vague phrase can't bridge two outcomes. */
function cluster(all: Part[]) {
  const groups: Part[][] = [];
  for (const part of all) {
    if (part.i.kind === 'exclusion' || part.i.kind === 'decision') continue;
    const group = groups.find(g => {
      const first = g[0]!;
      if (part.org !== first.org || part.solo || first.solo) return false;
      if (part.file?.batch || first.file?.batch) return !!part.file?.batch && first.file?.batch === part.file.batch;
      if (g.some(x => x.i.dueDate && part.i.dueDate && x.i.dueDate !== part.i.dueDate)) return false;
      const shared = overlap(first.tokens,part.tokens);
      return first.label.toLowerCase() === part.label.toLowerCase() || (shared >= 2 && shared >= Math.min(first.tokens.length,part.tokens.length) / 2);
    });
    if (group) group.push(part); else groups.push([part]);
  }
  return groups;
}

function resultsFor(play: PlayEvidence) {
  return play.jobs.flatMap(job => [
    ...job.checks.map(c => `${c.observed ? 'Observed' : 'Reported'} ${c.exitCode == null ? 'unknown' : c.exitCode === 0 ? 'pass' : 'failure'}: ${c.name}`),
    ...job.criteria.map(c => `${c.status === 'unknown' ? 'Unknown' : c.status === 'claimed_pass' ? 'Reported pass' : 'Reported failure'}: ${c.id} ${c.note}`),
    ...job.risks.map(r => `Risk: ${r}`), ...job.blockers.map(r => `Blocked: ${r}`),
  ]);
}

export function projectBriefs(p: DailyInput): DailyBrief[] {
  const candidates = requests(p.projectId,p.proposals ?? [],p.meetings,p.items);
  const all = parts({...p,items:[...p.items,...candidates]});
  const quotes = unique([...p.meetings.map(m => m.quote), ...p.items.flatMap(i => i.provenance.map(r => r.quote && r.sourceKind === 'meeting' ? r.quote : ''))]);
  const clean = (s: string) => sanitize(s, 3000, quotes).replace(/DAVE-(Items|Objective):/gi,'');
  const briefs: DailyBrief[] = [];
  for (const group of cluster(all)) {
    const first = group[0]!;
    const itemIds = group.map(x => x.i.id).sort();
    const id = hash('daily', p.projectId, ...itemIds);
    const linked = (ids: string[]) => ids.some(i => itemIds.includes(i));
    const decisions = all.filter(x => ['decision','exclusion'].includes(x.i.kind) && x.org === first.org && overlap(first.tokens, words(x.i.title)) >= 2);
    const changes = decisions.filter(x => revision.test(x.i.title) || dismissed.test(x.i.title));
    const amended = new Map<string,string>();
    const current = group.filter(x => !changes.some(d => d.i.lastSupportedAt > x.i.lastSupportedAt && !x.i.locked &&
      (d.i.title.toLowerCase().includes(x.label.toLowerCase()) || overlap(words(x.i.title),words(d.i.title)) >= 3) &&
      (dismissed.test(d.i.title) || overlap(words(x.i.title).filter(t => !first.tokens.includes(t)),words(d.i.title)) > 0)));
    for (const original of group) {
      if(current.includes(original)) continue;
      const change=changes.filter(d=>d.i.lastSupportedAt>original.i.lastSupportedAt).sort((a,b)=>byTime(b.i.lastSupportedAt,a.i.lastSupportedAt))[0];
      if(!change || dismissed.test(change.i.title))continue;
      amended.set(original.i.id,change.i.lastSupportedAt);
      current.push({...original,i:{...original.i,title:change.i.title,detail:null,goal:null,acceptance:[],lastSupportedAt:change.i.lastSupportedAt}});
    }
    const active = current.filter(x => isOpen(x.i) && x.i.evidenceState !== 'verified');
    if (!active.length && !current.some(x => x.i.evidenceState === 'verified')) continue;
    const activeIds = active.map(x => x.i.id);
    const anchor = active.find(x => x.i.goal) ?? active.find(x => x.i.kind === 'commitment') ?? active[0] ?? first;
    const i = anchor.i;
    const pending = active.filter(x=>candidates.includes(x.i)).map(x=>({id:x.i.id,title:x.i.title,proposalId:p.proposals!.find(q=>q.itemId===x.i.id && q.status==='pending')!.id}));
    const title = i.goal || (group.length > 1 ? anchor.label : i.title);
    const goal = clean(title) || 'Review the private requirement in DAVE';
    const due = active.flatMap(x => x.i.dueDate ? [x.i.dueDate] : []).sort()[0] ?? (i.lane !== 'extra' && i.lane !== 'phase2' && !anchor.external ? p.targetDate ?? null : null);
    const days = due ? dayNumber(due) - dayNumber(projectDay(p.now)) : Infinity;
    const objs = p.objectives?.filter(o => linked(o.targetItemIds)) ?? [];
    const play = p.play?.filter(e => e.proposalId && objs.some(o => o.id === e.proposalId)).sort((a,b) => byTime(b.updatedAt,a.updatedAt))[0];
    const lastReview = latest(active.flatMap(x => x.file?.reviewed ? [x.file.reviewed] : x.i.reopenCount ? [x.i.updatedAt] : []));
    const handed = latest(active.flatMap(x => [x.file?.handed, x.i.sentAt].filter((t): t is string => !!t)));
    const since = latest([lastReview,handed].filter(Boolean));
    const events = p.events.filter(e => e.projectId === p.projectId && e.itemIds.some(t => activeIds.includes(t)) && (!since || byTime(e.at,since) > 0)).sort((a,b) => byTime(b.at,a.at));
    const run = events.find(e => e.link === 'explicit' && e.kind === 'run_finished');
    const live = play && (!since || byTime(play.updatedAt,since) > 0) && (!run || byTime(play.updatedAt,run.at) >= 0) ? play : null;
    const running = live && ['authorized','running'].includes(live.state);
    const underway = running || !!handed || active.some(x => x.i.status === 'in_progress' || x.sources.some(m => m.status === 'planned')) ||
      p.tasks?.some(t => t.status === 'in_progress' && active.some(x => t.title.toLowerCase() === x.i.title.toLowerCase()));
    const result = unique([...(live ? resultsFor(live) : []), ...events.slice(0,3).map(e => `${e.link === 'title' ? 'Possible match only' : e.source} · ${e.outcome}: ${e.summary || e.title}`)]);
    const report = !!run || (!!live && !running && !['planning','awaiting_approval'].includes(live.state));
    const leadOnly = events.length || active.some(x => !x.file?.gap && (['implementation_observed','unverified'].includes(x.i.evidenceState) || x.sources.some(m => m.status === 'looks_done')));
    const scopeChanged = !!handed && [...active,...decisions].some(x => x.i.lastSupportedAt > handed || x.i.createdAt > handed);
    const dependencies = active.flatMap(x => x.i.dependsOn);
    const blocked = dependencies.some(d => !p.items.some(t => t.id === d && (t.status === 'done' || t.evidenceState === 'verified')));
    const focus = linked(p.focus ?? []);
    const unlocks = p.items.some(t => isOpen(t) && linked(t.dependsOn));
    const conditional = (condition.test(i.title) && !triggerMet(i,anchor.sources,p.meetings)) && !dependencies.length && !i.locked;
    const investigation = investigate.test(i.title);
    const human = personal.test(i.title) || i.kind === 'blocker';
    const tentative = active.every(x => x.i.basis === 'inferred' && !x.i.locked && !x.i.provenance.some(r => r.sourceKind === 'delivery-plan') && !(x.i.kind === 'commitment' && x.sources.some(m => m.speakerRole === 'me')));
    const external = anchor.external;
    const follow = external && (days <= 0 || (!due && dayNumber(projectDay(p.now)) - dayNumber(i.lastSupportedAt) >= 7));
    const gap = active.find(x => x.file?.gap)?.file?.gap;
    const move: Move = !active.length ? 'verified' : external ? follow ? 'follow up' : 'waiting' : scopeChanged ? 'scope changed' : running ? 'underway' : report ? 'review' : underway ? 'underway' : leadOnly ? 'review' : blocked || conditional || i.evidenceState === 'blocked' ? 'waiting' : tentative || (i.kind === 'commitment' && i.owner === 'unknown') ? 'clarify' : human ? 'personal' : 'delegate';
    const paused = !!p.skipped?.some(t => itemIds.includes(t));
    const actionable = !['verified','waiting','underway'].includes(move) && !paused && (focus || (i.lane !== 'extra' && i.lane !== 'phase2') || days <= 2);
    const verb: Record<Move,string> = { delegate: investigation ? 'Investigate' : gap ? 'Return the remaining gap' : 'Hand to EZCODER', personal: '', review: 'Review', clarify: 'Confirm scope and owner', 'follow up': 'Follow up', waiting: 'Waiting', underway: 'Already delegated', 'scope changed': 'Review changed scope', verified: 'Verified' };
    const action = `${paused ? 'Deferred: ' : ''}${verb[move] ? verb[move]+': ' : ''}${goal}`;
    const preparation = move === 'delegate' || move === 'scope changed';
    const impact = /\b(outage|production down|cannot (?:pay|log in)|payroll|data loss|launch|before the call|blocked|regulatory|penalty)\b/i.test(current.map(x => x.i.title+' '+(x.i.detail ?? '')).join(' '));
    const score = (days < 0 ? 105 : days === 0 ? 110 : days === 1 ? 85 : days <= 3 ? 58 : days <= 7 ? 30 : 0) + (focus ? 46 : 0) + (p.priority ? (6-p.priority)*5 : 0) + (impact ? 35 : 0) + (unlocks ? 20 : 0) + (preparation && days <= 3 ? 12 : 0) + (move === 'scope changed' ? 40 : move === 'review' ? 22 : move === 'clarify' ? -18 : 0);
    const reasons = [due ? `${days < 0 ? 'Overdue since' : days === 0 ? 'Due today,' : 'Due'} ${due}.` : '', focus ? 'You put this first.' : p.priority ? `Your priority #${p.priority}.` : '',
      impact ? 'Delay risks a critical workflow.' : '', unlocks ? 'Other work depends on this.' : '',
      move === 'scope changed' ? 'Requirements changed after handoff. Update the existing assignment, not a second one.' :
      move === 'review' ? report ? `EZCODER: ${run?.outcome ?? live?.state}. Check the result before accepting or returning a gap.` : 'Possible progress, not proof. Check before assigning another build.' :
      move === 'underway' ? 'Leave it with the agent. No new assignment.' : move === 'waiting' ? conditional ? 'The condition is not confirmed.' : external ? `Waiting on ${i.owner === 'client' ? 'the client' : 'someone else'}.` : 'A prerequisite is still open.' :
      move === 'follow up' ? 'The dependency needs a check, not a new build.' : move === 'clarify' ? 'The evidence does not establish your commitment.' : move === 'delegate' ? 'Starting now leaves time to review the result.' : move === 'personal' ? 'This needs you, not an agent.' : 'Verified work is protected. Delivery and acceptance are separate.'];
    const why = reasons.filter(Boolean).join(' ');
    const section = (heading: string, lines: string[]) => {
      const values = unique(lines.map(clean));
      return values.length ? [heading, ...values.map(v => `- ${v}`)].join('\n') : '';
    };
    const describe = (x: Part) => unique([x.i.title,x.i.detail ?? '']).join(' — ');
    const checks = active.flatMap(x => x.i.acceptance);
    const status = (x: Part) => x.i.readinessReached === 'client_accepted' ? 'Accepted' : ['usable_by_client','deployed'].includes(x.i.readinessReached ?? '') ? 'Delivered' : x.i.evidenceState === 'verified' ? 'Verified' : 'Recorded complete';
    const remaining = gap ? [gap] : active.map(describe);
    const prd = human || external ? null : [
      `Goal: ${goal}`, `DAVE-Objective: ${id}`, `DAVE-Items: ${activeIds.join(',')}`, `Project: ${clean(p.projectName)}`,
      section('Who and why', current.flatMap(x => x.sources.map(m => m.feature?.outcome ?? '')).concat(current.map(x => x.i.goal ?? x.i.detail ?? ''))),
      section('Keep unchanged', current.filter(x => !active.includes(x)).flatMap(x => [`${status(x)}: ${describe(x)}`,...x.i.acceptance])),
      section('Current decisions (override earlier wording)', decisions.map(x => x.i.title)),
      section(investigation ? 'Question to investigate — do not implement a proposed fix' : tentative ? 'Proposed scope — confirm before starting' : gap ? 'Only the remaining gap' : report || leadOnly ? 'Check first — do not rebuild without evidence of a gap' : 'Remaining scope',remaining),
      section('Acceptance checks', checks),
      section('Check results — preserve passes; fix failures and verify unknowns only', live ? resultsFor(live) : []),
      section('Open questions', [conditional ? 'Has the stated condition been met?' : '', blocked ? 'Which prerequisites are still open?' : '',tentative ? 'Who owns this, and which requirements are agreed?' : '']),
      !checks.length ? 'Suggested check: demonstrate the requested outcome, including each exception, with representative data.' : '',
      `Delivery: ${due ? 'Due '+due+'. ' : ''}Return evidence for review. No release, external contact or execution authority is granted.`,
    ].filter(Boolean).join('\n\n');
    const updated = latest([...group.map(x => x.i.updatedAt), ...events.map(e => e.observedAt), ...decisions.map(x => x.i.updatedAt), ...[handed,lastReview,live?.updatedAt].filter((d): d is string => !!d)]);
    briefs.push({projectId:p.projectId,projectName:p.projectName,id,revision:hash(id,updated,move,prd ?? action),itemIds,activeIds,goal,prd,move,action,why,due,score,actionable,result,updated,grouped:!!first.file?.batch});
    const brief = briefs.at(-1)!;
    if (pending.length) {
      brief.pending = pending;
      brief.prd = null;
      if(brief.move!=='waiting') {
        brief.move=brief.move==='underway'?'scope changed':'clarify';
        brief.action=`Confirm the requested scope: ${goal}`;
        brief.why=`${pending.length} requested change${pending.length===1?' is':'s are'} not yet agreed. ${brief.due?`Due ${brief.due}.`:''}`;
        brief.actionable=true;
      }
    }
    if(brief.move==='delegate' && (i.kind==='commitment' && i.owner==='unknown' || i.owner==='unknown' && i.basis==='inferred' && !pending.length)) {
      brief.move='clarify'; brief.action=`Confirm who owns this: ${goal}`; brief.prd=null;
      brief.why='Responsibility is unclear. Confirm before assigning work.';
    }
    const amendedAt=latest([...amended.values()]);
    if(amendedAt && amendedAt>brief.updated)brief.updated=amendedAt;
    if(amendedAt && group.some(x=>(x.file?.handed || x.i.sentAt) && (x.file?.reviewed ?? '') < amendedAt)) {
      brief.move='scope changed'; brief.action=`Review the changed scope: ${goal}`;
      brief.why='The agreement changed during the handoff. Amend that assignment rather than starting another.';
    }
    if(brief.prd && brief.move==='delegate') {
      const purpose=unique(active.map(x=>x.i.detail && x.i.detail!==x.i.title ? clean(x.i.detail) : ''));
      const context=purpose.length ? `Purpose: ${purpose.join(' ')}` : `Outcome for ${clean(p.projectName)}: ${goal}`;
      brief.prd=brief.prd.replace('Remaining scope',`${context}\n\nRemaining scope`);
    }
    if(brief.move==='scope changed')brief.actionable=true;
    brief.action=brief.action.replace(/^Investigate: (?=Investigate )/i,'');
    brief.revision=hash(brief.revision,brief.action,brief.prd ?? '',...pending.map(x=>x.proposalId));
  }
  return briefs.sort(order);
}
function order(a: DailyBrief,b: DailyBrief) {
  return Number(b.actionable)-Number(a.actionable) || b.score-a.score || (a.due ?? 'z').localeCompare(b.due ?? 'z') || a.id.localeCompare(b.id);
}
export function daily(briefs: DailyBrief[], coverage: string[]): Daily {
  const sorted = [...briefs].sort(order);
  const [lead, ...others] = sorted.filter(b => b.actionable);
  const urgent = others.filter(b => b.due && b.score >= 50 || b.move === 'scope changed');
  const alt = others[0];
  const comparison = lead && alt ? (lead.due && lead.due === alt.due ? `Both this and ${alt.goal} are due ${lead.due}. Check for a conflict.` :
    `Before ${alt.projectName}: ${alt.goal} — ${lead.score === alt.score ? 'equal priority; either can go first.' : alt.why}`) : '';
  return { lead:lead ?? null, urgent, comparison, coverage, briefs:sorted };
}
