import type { IntelItem, Proposal } from './types.ts';
import type { MeetingItem } from '../meetings/types.ts';
import { significantTokens } from './store.ts';

/** Project only, and only at read time: proposals are not agreements. */
export function requests(projectId:string, proposals:Proposal[], calls:MeetingItem[], stored:IntelItem[]) {
  const byId = new Map(calls.map(c => [c.id,c]));
  const known = new Set(stored.map(i=>i.id));
  const pending:IntelItem[]=[];
  for(const q of proposals){
    if(q.projectId!==projectId || q.status!=='pending' || q.kind!=='new_requirement' || !q.itemId || known.has(q.itemId)) continue;
    const call=q.provenance.flatMap(r=>byId.get(r.sourceId ?? '') ?? []).find(c=>c.projectId===projectId && c.status==='open' && c.strength==='firm' && c.kind==='suggestion');
    if(!call) continue;
    pending.push({id:q.itemId,projectId,kind:'requirement',title:call.text,detail:null,basis:'inferred',status:'open',evidenceState:'unknown',
      readinessTarget:null,readinessReached:null,owner:'unknown',dueDate:call.dueDate,acceptance:[],dependsOn:[],locked:false,
      provenance:q.provenance,lastSupportedAt:call.meetingAt,createdAt:q.createdAt,updatedAt:call.updatedAt,lane:null,goal:null,
      verifiedAt:null,sentAt:null,reopenCount:0});
    known.add(q.itemId);
  }
  return pending;
}

/** Only a dated positive match for the same named trigger can release a conditional promise. */
export function triggerMet(i:IntelItem,sources:MeetingItem[],calls:MeetingItem[]) {
  const phrase=i.title.split(/\b(?:if|provided that|once|as soon as|after)\b/i)[1];
  if(!phrase) return false;
  const terms=significantTokens(phrase).filter(t=>!['file','client','send','sent','arrive','receive','received','approves','approving','arrives','sends','uploads','get','they','have','has','approve','approved','approval','are','was','been'].includes(t));
  const confirmed=/\b(approved|accepted|signed off)\b/i;
  const approval=/approv|sign.off/i.test(phrase);
  if (!terms.length || !(approval || /send|arriv|receiv|upload|provid/i.test(phrase))) return false;
  const related=calls.filter(c=>c.projectId===i.projectId && c.meetingAt>i.lastSupportedAt && c.status!=='dropped' && c.strength==='firm' &&
    sources.every(s=>[...s.companies].sort().join('|')===[...c.companies].sort().join('|')) &&
    terms.every(t=>significantTokens(c.text).includes(t))).sort((a,b)=>b.meetingAt.localeCompare(a.meetingAt))[0];
  if(!related || /\b(not|never|hasn't|haven't|without|if|will|pending|awaiting|waiting|rejected)\b/i.test(related.text)) return false;
  return approval ? confirmed.test(related.text) : /\b(received|arrived|uploaded|sent|provided)\b/i.test(related.text);
}
