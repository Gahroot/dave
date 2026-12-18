import { afterEach, it, expect } from 'vitest';
import { intelHarness } from './intel-fixture.ts';
import { daily, projectBriefs } from '../src/intel/daily.ts';
import { sourcePaths } from '../src/shared/paths.ts';
import { createWorkService } from '../src/work/service.ts';
import { assistantRow, initRepo, runFinished, sessionHeader, userRow, writeSession } from './work-fixtures.ts';
import { intelService } from '../src/intel/service.ts';
import { insertEvent } from '../src/work/store.ts';
import type { PlayEvidence } from '../src/work/play-evidence.ts';

const close: (()=>void)[]=[];
afterEach(()=>{for (const f of close.splice(0)) f();});
function setup() {
  const h = intelHarness([{id:'p1',name:'Studio'},{id:'p2',name:'Gallery'}]);
  close.push(h.close);
  return h;
}
const day = new Date('2026-10-12T12:00:00Z');
it('folds twelve details across meetings without losing a callback or mixing projects',()=>{
  const h=setup();
  for(let k=0;k<12;k++) h.addItem({id:`m${k}`,recordingId:`${k%3}`,text:`Donor export: preserve column ${k}`,quote:`A private exact request number ${k}`});
  h.addItem({id:'call',recordingId:'0',text:'Call the donor export lead',quote:'A long unrelated private discussion',due:'2026-10-12'});
  h.addItem({id:'other',recordingId:'9',project:'p2',text:'Donor export: preserve column 200',quote:'Unrelated client quote'});
  h.intel.reconcileSync();
  const before=h.snapshot();
  const d=h.intel.focus().daily!;
  expect(d.lead).toMatchObject({move:'personal',due:'2026-10-12',prd:null});
  expect(d.briefs).toHaveLength(3);
  const b=d.briefs.find(b=>b.prd && b.projectId==='p1')!;
  expect(b.itemIds).toHaveLength(12);
  for(let k=0;k<12;k++) expect(b.prd).toContain(`column ${k}`);
  expect(b.prd).not.toMatch(/private exact|column 200/);
  expect(h.intel.projectIntel('p1').daily!.lead?.action).toBe(d.lead!.action);
  expect(h.snapshot()).toBe(before);
});
it('keeps ownership, tentative ideas, conditions and investigation separate',()=>{
  const h=setup();
  h.addItem({id:'a',recordingId:'1',text:'Build a new dashboard',strength:'tentative'});
  h.addItem({id:'b',recordingId:'1',text:'Send the import file',role:'client',due:'2026-10-15'});
  h.addItem({id:'c',recordingId:'1',text:'Fix records if the sample arrives'});
  h.addItem({id:'d',recordingId:'1',text:'Investigate the duplicate records',quote:'I will look at why this happens'});
  h.intel.reconcileSync();
  const d=h.intel.focus().daily!;
  expect(d.briefs.filter(b=>b.actionable)).toHaveLength(1);
  expect(d.lead?.prd).toContain('do not implement');
  expect(d.briefs.filter(b=>b.move==='waiting')).toHaveLength(2);
  expect(d.coverage.join(' ')).toContain('EZCODER');
});
it('remembers corrections after reopen and refuses stale/cross-project edits',()=>{
  const h=setup();
  h.intel.addItem('p1',{kind:'requirement',title:'Show sales'});
  h.intel.addItem('p1',{kind:'requirement',title:'Reconcile totals'});
  h.intel.addItem('p2',{kind:'requirement',title:'Other accounts'});
  const [a,b]=h.intel.projectIntel('p1').daily!.briefs;
  expect(()=>h.intel.fileBrief('p1',a!.revision,'combine',h.intel.projectIntel('p2').daily!.lead!.revision)).toThrow();
  const combined=h.intel.fileBrief('p1',a!.revision,'combine',b!.revision).daily!.briefs;
  expect(combined).toHaveLength(1);
  expect(()=>h.intel.fileBrief('p1',a!.revision,'verify')).toThrow();
  const next=intelService(h.db,{latest:()=>null,now:()=>new Date('2026-10-13')});
  expect(next.projectIntel('p1').daily!.briefs).toHaveLength(1);
  expect(next.fileBrief('p1',next.projectIntel('p1').daily!.briefs[0]!.revision,'split').daily!.briefs).toHaveLength(2);
  next.close();
});
it('goes from delegated to one review on a marked session, then only the gap, without closing a promise',async()=>{
  const h=setup();
  h.addItem({id:'promise',recordingId:'1',text:'Build the monthly export',quote:'I can do that for you this week'});
  h.intel.reconcileSync();
  const b=h.intel.focus().daily!.lead!;
  const paths=sourcePaths(h.home,h.home);
  const repo=h.home+'/studio'; initRepo(repo);
  const work=createWorkService({db:h.db,paths,intel:h.intel,projects:()=>[{id:'p1',name:'Studio',path:repo}],now:()=>day});
  close.unshift(work.close);
  expect(h.intel.fileBrief('p1',b.revision,'handed').daily!.lead).toBeNull();
  writeSession(paths.ezcoder.sessions,'Users_fixture_studio','2026-10-12T11-00-00_r.jsonl',[
    sessionHeader('r',repo),userRow(b.prd!),assistantRow('Totals pass, check timezone.'),runFinished(1,'completed','2026-10-12T11:10:00.000Z')]);
  h.setNow(day.toISOString());
  await work.poll();
  const review=h.intel.focus().daily!.lead!;
  expect(review.move).toBe('review');
  expect(review.result.join(' ')).toContain('check timezone');
  const gap=h.intel.fileBrief('p1',review.revision,'return','Fix timezone only').daily!.lead!;
  expect(gap.move).toBe('delegate');
  expect(gap.prd).toContain('Fix timezone only');
  expect(h.intel.fileBrief('p1',gap.revision,'verify').daily!.lead).toBeNull();
  expect(h.meetings.item('promise')!.status).toBe('open');
});
it('does not treat a similar commit as fulfillment or request a second implementation',()=>{
  const h=setup();
  const i=h.intel.addItem('p1',{kind:'requirement',title:'Build tax schedules'}).items[0]!;
  insertEvent(h.db,{id:'c',projectId:'p1',source:'git',ref:'sha',kind:'commit',outcome:'committed',title:i.title,summary:null,at:day.toISOString(),observedAt:day.toISOString(),objectiveId:null,itemIds:[i.id],link:'title'});
  expect(h.intel.focus().daily!.lead).toMatchObject({move:'review',why:expect.stringContaining('not proof')});
});
it('shows eight passes, one failure and one unknown together while leaving verification to the owner',()=>{
  const h=setup();
  const pi=h.intel.addItem('p1',{kind:'requirement',title:'Build tax schedules'});
  const job={jobId:'j',project:'Studio',state:'completed' as const,worktree:null,branch:null,baseCommit:null,headCommit:null,commits:[],changedFiles:[],checks:Array.from({length:10},(_,i)=>({name:`check ${i}`,observed:true,exitCode:i<8?0:i===8?1:null})),criteria:[],risks:[],blockers:[]};
  const e={objectiveId:'obj',revision:null,verifiedBy:null,proposalId:pi.objective!.id,updatedAt:day.toISOString(),state:'completed',jobs:[job]} as PlayEvidence;
  const p={...pi,now:day,meetings:[],events:[],objectives:[pi.objective!],play:[e]};
  const d=projectBriefs(p)[0]!;
  expect(d.move).toBe('review');
  expect(d.result.filter(r=>r.includes('pass'))).toHaveLength(8);
  expect(d.prd).toContain('failure: check 8');
  expect(d.prd).toContain('unknown: check 9');
  expect(daily(projectBriefs({...p,play:[{...e,state:'running'}]}),[]).lead).toBeNull();
});
it('surfaces a competing deadline instead of ranking by volume',()=>{
  const h=setup();
  for(let k=0;k<10;k++) h.intel.addItem('p1',{kind:'requirement',title:`Fix delivery report ${k}`});
  h.intel.addItem('p1',{kind:'commitment',title:'Call accounting',owner:'me',dueDate:'2026-10-12'});
  h.intel.addItem('p2',{kind:'commitment',title:'Call payroll',owner:'me',dueDate:'2026-10-12'});
  const d=h.intel.focus().daily!;
  expect(d.lead?.projectId).toBe('p2');
  expect(d.comparison).toContain('conflict');
  expect(d.urgent).toHaveLength(1);
});
it('amends a delegated rule instead of losing it or opening a second assignment',()=>{
  const h=setup();
  const pi=h.intel.addItem('p1',{kind:'requirement',title:'Donation export: group by household'});
  const old=pi.items[0]!;
  const at='2026-10-13T12:00:00Z';
  const input={...pi,items:[{...old,sentAt:old.createdAt},{...old,id:'d',title:'Donation export: group by address instead of household',kind:'decision' as const,lastSupportedAt:at}],events:[],meetings:[],now:new Date(at)};
  const one=projectBriefs(input);
  expect(one).toHaveLength(1);
  expect(one[0]!.move).toBe('scope changed');
  expect(one[0]!.prd).toContain('group by address');
  expect(one[0]!.prd).not.toContain('group by household');
  expect(projectBriefs({...input,items:[input.items[0]!,{...input.items[1]!,title:'Donation export: no longer needed'}]})).toHaveLength(0);
});
it('releases a condition only after a matching positive confirmation',()=>{
  const h=setup();
  h.addItem({id:'a',recordingId:'1',text:'Prepare the receipt if the client approves the budget',quote:'If we have that approval I will do the work.'});
  h.intel.reconcileSync();
  const p={...h.intel.projectIntel('p1'),meetings:h.meetings.items({projectId:'p1'}),now:day,events:[]};
  const call={...p.meetings[0]!,id:'b',text:'The budget was approved',meetingAt:'2026-10-12T12:00:00Z'};
  expect(projectBriefs(p)[0]!.move).toBe('waiting');
  expect(projectBriefs({...p,meetings:[...p.meetings,{...call,text:'The budget was not approved'}]})[0]!.move).toBe('waiting');
  expect(projectBriefs({...p,meetings:[...p.meetings,call]})[0]!.move).toBe('delegate');
});
it('captures the first result from a known but inactive project before another portfolio scan',async()=>{
  const h=setup(); const paths=sourcePaths(h.home,h.home); const repo=h.home+'/quiet';initRepo(repo);
  h.intel.addItem('p1',{kind:'requirement',title:'Repair sales report'});
  const work=createWorkService({db:h.db,paths,intel:h.intel,projects:()=>[],knownProjects:()=>[{id:'p1',name:'Studio',path:repo}],now:()=>day});
  close.unshift(work.close);
  const b=h.intel.focus().daily!.lead!;
  writeSession(paths.ezcoder.sessions,'quiet','result.jsonl',[sessionHeader('run',repo),userRow(b.prd!),assistantRow('Return evidence'),runFinished(1,'completed','2026-10-12T11:00:00.000Z')]);
  await work.poll();
  expect(h.intel.focus().daily!.lead?.move).toBe('review');
});
