import { useState } from 'react';
import { CalendarDays, Clock3, FileCheck2, Hand, Send, BookOpenCheck, CircleHelp, CheckCheck, Timer, ListFilter, TriangleAlert } from 'lucide-react';
import type { Daily, DailyBrief, Move } from '../../../intel/daily.ts';
import type { ProjectFocusRow } from '../../../intel/types.ts';
import { routeLink } from '../../navigation.ts';

const mark = {
  delegate:[Send,'Ready to hand off'], personal:[Hand,'For you'], review:[FileCheck2,'Review result'],
  clarify:[CircleHelp,'Decision needed'], 'follow up':[Clock3,'Follow up'], waiting:[Clock3,'Waiting'], underway:[Timer,'In progress'],
  'scope changed':[BookOpenCheck,'Scope changed'], verified:[CheckCheck,'Verified'],
} as const;
export const projectLink=(id:string)=>routeLink('focus',{project:id});
export function MoveMark({move}:{move: Move}) {
  const [Icon,label]=mark[move];
  return <span className="move-mark" data-move={move}><Icon size={16} aria-hidden="true"/>{label}</span>;
}
export function Due({date}:{date:string}) {
  const when=new Date(`${date}T12:00:00`);
  if(!Number.isFinite(+when)) return <span>{date}</span>;
  const today=new Date();today.setHours(12,0,0,0);
  const delta=Math.round((+when-+today)/86400000);
  return <time dateTime={date} title={date} className="brief-date" data-risk={delta<=0 || undefined}>
    {delta===0?'Today':delta===1?'Tomorrow':`${delta<0?'Overdue, ':''}${when.toLocaleDateString(undefined,{month:'short',day:'numeric',year:when.getFullYear()!==today.getFullYear()?'numeric':undefined})}`}
  </time>;
}
export function Agenda({d}:{d:Daily}) {
  const dated=d.briefs.filter(x=>x.due && x.move!=='verified' && x.id!==d.lead?.id).sort((a,b)=>a.due!.localeCompare(b.due!));
  const entries=[...new Set([...d.urgent,...dated])];
  const [expanded,expand]=useState(false);
  const cut=Math.max(3,d.urgent.length);
  return <aside className="agenda" aria-label="Other deadlines">
    <h2><CalendarDays size={17} aria-hidden="true"/>Coming up</h2>
    {!entries.length && <p>No other deadlines on record.</p>}
    {(expanded?entries:entries.slice(0,cut)).map(b=><a className="agenda-entry" href={projectLink(b.projectId)} key={b.id}>
      <span>{b.due?<Due date={b.due}/>:<TriangleAlert size={18} aria-label="Time-sensitive"/>}</span>
      <span><strong>{b.projectName}</strong>{b.action}</span>
    </a>)}
    {entries.length>cut && <button className="text-control" type="button" aria-expanded={expanded} onClick={()=>expand(!expanded)}>{expanded?'Show fewer':`All ${entries.length} deadlines`}</button>}
    {!!d.coverage.length && <div className="brief-warning"><TriangleAlert size={15} aria-hidden="true"/><div><strong>Partial coverage</strong><p>{d.coverage.join(' ')}</p><a href="#issues">Check sources</a></div></div>}
  </aside>;
}

const filters=['All projects','Needs you','In progress','Waiting'] as const;
export function ProjectMoves({rows,d}:{rows:ProjectFocusRow[];d:Daily}) {
  const [filter,setFilter]=useState<string>(filters[0]);
  const projects=new Map(rows.map(r=>[r.projectId,r]));
  const first=new Map<string,DailyBrief>();
  for(const b of d.briefs) if(!first.has(b.projectId)) first.set(b.projectId,b);
  const list=[...new Set([...first.keys(),...projects.keys()])].map(id=>({id,b:first.get(id),r:projects.get(id)}));
  const group=(b?:DailyBrief)=>b?.actionable?'Needs you':b?.move==='underway'?'In progress':b?.move==='waiting'?'Waiting':'';
  const matched=list.filter(({b})=>filter===filters[0] || group(b)===filter);
  return <section aria-label="Next moves" className="moves">
    <header><h2>Project moves <span>{list.length}</span></h2>
      <label><ListFilter aria-hidden="true" size={15}/><select aria-label="Filter project moves" value={filter} onChange={e=>setFilter(e.target.value)}>{filters.map(f=><option key={f}>{f}</option>)}</select></label></header>
    {matched.map(({b,r,id})=><a className="move-row" href={projectLink(id)} key={id}>
      <strong>{r?.projectName??b?.projectName}</strong>
      <span>{b?.action ?? 'Review project scope'}</span>
      {b?<MoveMark move={b.move}/>:<span>No active brief</span>}
      <span>{b?.due?<Due date={b.due}/>:null}</span><span className="move-end" aria-hidden="true"/>
    </a>)}
    {!matched.length && <p>No projects in this view. <button className="text-control" onClick={()=>setFilter(filters[0])}>Show all projects</button></p>}
  </section>;
}
