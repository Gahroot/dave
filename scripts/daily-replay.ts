/** Held-out, simulated evidence. Run from the repo with Node 24; only throwaway test stores. */
import { intelHarness } from '../test/intel-fixture.ts';
import assert from 'node:assert/strict';
const days=['2026-10-12','2026-10-13','2026-10-14','2026-10-15'];
const measures=()=>({wrongAssignments:0,missedDue:0,duplicatePicks:0,unsupportedCompletions:0,missingDetails:0,quietPicks:0});
const before=measures(),after=measures();
const expected=['keep the original tax rate','preserve credits','keep the refund date'];
const h=intelHarness([{id:'p1',name:'Practice'},{id:'p2',name:'Clinic'}]);
const elapsed:number[]=[];
try {
  for(const [index,date] of days.entries()) {
    h.setNow(`${date}T10:00:00Z`);
    if(index===1){
      expected.forEach((s,k)=>h.addItem({id:`m${k}`,recordingId:`${k+1}`,text:`Refund statement: ${s}`,quote:`We will need a change for statement line ${k}.`,due:'2026-10-15'}));
      h.addItem({id:'ring',recordingId:'4',project:'p2',text:'Call the clinic about the revised opening time',quote:'I will ring first thing tomorrow.',due:date});
      h.addItem({id:'hold',recordingId:'4',project:'p2',text:'Prepare a map if the lease is signed',quote:'We need a lease first.'});
    }
    if(index===2){
      // This is external evidence for yesterday, not a feature available at yesterday's cutoff.
      h.db.prepare("UPDATE meeting_items SET status='done' WHERE id='ring'").run();
    }
    h.intel.reconcileSync();
    const start=performance.now();const f=h.intel.focus();elapsed.push(performance.now()-start);
    const d=f.daily!;
    const all=['p1','p2'].flatMap(id=>h.intel.projectIntel(id).items);
    const matches=(ids:string[],name:string)=>all.some(i=>ids.includes(i.id) && i.title.includes(name));
    const was=f.queue.map(o=>o.targetItemIds);
    const is=d.briefs.filter(b=>b.actionable).map(b=>b.activeIds);
    for(const [rows,result] of [[was,before],[is,after]] as const){
      if(index===0)result.quietPicks+=rows.length;
      if(index===1 && !rows.some(ids=>matches(ids,'Call the clinic')))result.missedDue++;
      result.wrongAssignments+=rows.filter(ids=>matches(ids,'lease')).length;
      const targets=rows.filter(ids=>matches(ids,'Refund statement'));
      result.duplicatePicks+=Math.max(0,targets.length-1);
      if(index===2)result.missingDetails=expected.filter(s=>!matches(targets[0]??[],s)).length;
      result.unsupportedCompletions+=all.filter(i=>i.status==='done' && !i.title.includes('Call the clinic')).length;
    }
    if(index===1) assert.equal(d.lead?.projectId,'p2');
    if(index===2)assert(expected.every(s=>d.briefs.some(b=>b.prd?.includes(s))));
    console.log(date,JSON.stringify({legacyRows:was.length,dailyRows:is.length,lead:d.lead?.move??null}));
  }
  console.log({before,after,combinedReadMs:elapsed.map(n=>Math.round(n*10)/10)});
} finally { h.close(); }
