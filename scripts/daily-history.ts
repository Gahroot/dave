/** Local evaluation only. No live migrations, no network and no identifying output. */
import { DatabaseSync, backup } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir, homedir } from 'node:os';
import { join } from 'node:path';
import { intelStore } from '../src/intel/store.ts';
import { meetingStore } from '../src/meetings/store.ts';
import { readEvents } from '../src/work/store.ts';
import { daily,projectBriefs } from '../src/intel/daily.ts';
import { deriveReadiness,deriveStage } from '../src/intel/outcome.ts';
import { prioritizeAll } from '../src/intel/prioritize.ts';
import { repo } from '../src/db/repo.ts';
import { directionStore } from '../src/intel/direction-store.ts';

const dir=mkdtempSync(join(tmpdir(),'dave-comparison-'));
const copy=join(dir,'history.db');
try {
  const src=new DatabaseSync(join(homedir(),'.portfolio-command-center','pcc.db'),{readOnly:true});
  try { await backup(src,copy); } finally { src.close(); }
  const db=new DatabaseSync(copy,{readOnly:true});
  try {
    const history=intelStore(db), calls=meetingStore(db), directions=directionStore(db);
    const scan=repo(db).latest();
    const projects=[...(scan?.active??[]),...(scan?.other??[])].filter(p=>!p.override.hidden);
    const data=projects.map(p=>({projectId:p.id,projectName:p.name,items:history.items(p.id),meetings:calls.items({projectId:p.id,limit:5000}),events:readEvents(db,{projectId:p.id,limit:100}),dir:directions.get(p.id)})).filter(p=>p.items.length);
    const metrics={projects:data.length,items:data.flatMap(p=>p.items).length,days:0,oldLeads:0,newLeads:0,changedProject:0,oldLaterLink:0,newLaterLink:0,latestBriefs:0,latestGrouped:0,latestUrgent:0};
    for(let delta=13;delta>=0;delta--) {
      const now=new Date(Date.now()-delta*86400000),at=now.toISOString();
      // Exclude mutable rows if their current version was not yet available. Not event sourcing.
      const inputs=data.map(p=>{
        const items=p.items.filter(i=>i.createdAt<=at && i.updatedAt<=at && i.lastSupportedAt<=at);
        const direction=p.dir && p.dir.updatedAt<=at?p.dir:undefined;
        const readiness=deriveReadiness(items);
        return {...p,items,readiness,now,stage:deriveStage(items,readiness,false),hasOutcome:false,outcomeDraftPending:false,uncertain:null,direction,
          focus:direction?.focusItemIds,priority:direction?.priority,meetings:p.meetings.filter(m=>m.meetingAt<=at && m.updatedAt<=at),events:p.events.filter(e=>e.observedAt<=at && e.at<=at)};
      });
      const before=prioritizeAll(inputs,now).queue[0];
      const after=daily(inputs.flatMap(projectBriefs),[]);
      const later=data.flatMap(p=>p.events).filter(e=>e.link==='explicit' && e.observedAt>at && Date.parse(e.observedAt)<=now.getTime()+86400000);
      metrics.days++;
      if(before) metrics.oldLeads++;
      if(after.lead) metrics.newLeads++;
      if(before && after.lead && before.projectId!==after.lead.projectId) metrics.changedProject++;
      if(later.some(e=>e.projectId===before?.projectId && e.itemIds.some(id=>before?.targetItemIds.includes(id)))) metrics.oldLaterLink++;
      if(later.some(e=>e.projectId===after.lead?.projectId && e.itemIds.some(id=>after.lead?.itemIds.includes(id)))) metrics.newLaterLink++;
      if(!delta){metrics.latestBriefs=after.briefs.length;metrics.latestGrouped=after.briefs.filter(b=>b.itemIds.length>1).length;metrics.latestUrgent=after.urgent.length;}
    }
    const current=data.flatMap(p=>projectBriefs({...p,now:new Date()}));
    const tally=(values:string[])=>Object.fromEntries([...new Set(values)].map(k=>[k,values.filter(x=>x===k).length]));
    const inScope=data.flatMap(p=>p.meetings.filter(m=>m.status==='open' && m.strength==='firm'));
    const labels=inScope.filter(m=>m.deliverable).map(m=>m.projectId+':'+m.deliverable!.toLowerCase());
    const related=data.flatMap(p=>p.items.filter(i=>current.some(b=>b.itemIds.includes(i.id))));
    console.log(JSON.stringify({metrics,activeKinds:tally(related.map(i=>i.kind)),moves:tally(current.map(b=>b.move)),
      firmOpen:tally(inScope.map(m=>m.kind)),namedDeliverables:labels.length,reusedLabels:labels.length-new Set(labels).size,
      distinctProjects:new Set(current.map(b=>b.projectId)).size}));
  } finally {db.close();}
} finally {rmSync(dir,{recursive:true});}
