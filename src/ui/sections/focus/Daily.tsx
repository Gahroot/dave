import { Clipboard, FileText } from 'lucide-react';
import { Agenda, Due, MoveMark } from './Agenda.tsx';
import { useEffect, useState } from 'react';
import { Button, Group, NativeSelect, Stack, Text, Textarea, Title } from '@mantine/core';
import type { Daily, DailyBrief } from '../../../intel/daily.ts';
import type { ProjectIntel } from '../../../intel/types.ts';
import { CopyText } from '../../components/CopyText.tsx';
import { intelApi } from '../../intel-api.ts';
import { routeLink } from '../../navigation.ts';
import type { Run } from './DeliveryPlan.tsx';

function CopyBrief({b}:{b:DailyBrief}) {
  if (!b.prd) return null;
  return <Stack gap="xs">
    <Group gap="xs" align="start">
      <CopyText leftSection={<Clipboard size={15} aria-hidden="true"/>} label="Copy goal" text={b.goal} size="sm" />
      <CopyText leftSection={<FileText size={15} aria-hidden="true"/>} label="Copy goal and PRD" text={b.prd} size="sm" variant={b.move==='delegate'?'filled':'default'} />
    </Group>
    <details className="quiet-details"><summary>Read the handoff</summary>
      <article className="brief-paper">{b.prd.split('\n\n').map((block,index)=>{
        const [head,...lines]=block.split('\n');
        return <div key={index}>{head?.startsWith('DAVE-')?<code>{head}</code>:<strong>{head}</strong>}{lines.map((line,k)=><p key={k}>{line}</p>)}</div>;
      })}</article>
    </details>
  </Stack>;
}
function Results({b}:{b:DailyBrief}) {
  if (!b.result.length) return null;
  return <details className="quiet-details" open={b.move==='review'}><summary>Work evidence</summary>
    {b.result.map(r => <Text size="sm" key={r} mt="xs">{r}</Text>)}
  </details>;
}
function Coverage({d}:{d:Daily}) {
  return d.coverage.length ? <Text size="sm" c="dimmed">Partial coverage: {d.coverage.join(' ')}</Text> : null;
}
function Nothing({d}:{d:Daily}) {
  return <Title order={2} size="lg">{d.coverage.length ? 'No confirmed action from the evidence available' : 'Nothing needs you right now'}</Title>;
}
const link = (b: DailyBrief) => routeLink('focus',{project:b.projectId});

/** Store only a timestamp locally, not a second history of client work. */
function Changes({d,at}:{d:Daily;at:string}) {
  const [since] = useState(() => { try { return localStorage.getItem('dave.focus.seen'); } catch { return null; } });
  useEffect(() => { try { localStorage.setItem('dave.focus.seen',at); } catch { /* no browser storage */ } },[at]);
  const changed = since ? d.briefs.filter(b => b.updated > since) : [];
  return changed.length ? <details className="quiet-details"><summary>Changed since your last visit ({changed.length})</summary>
    {changed.map(b => <Text key={b.id} size="sm"><a href={link(b)}>{b.projectName}</a>: {b.action}</Text>)}
  </details> : null;
}
export function Morning({d,at}:{d:Daily;at:string}) {
  const b = d.lead;
  return <section className="morning" aria-label="Today">
    <div className="morning-main" aria-live="polite">
      {b ? <>
        <div className="brief-byline"><a href={link(b)}>{b.projectName}</a><MoveMark move={b.move}/>{b.due && <Due date={b.due}/>}</div>
        <h2>{b.move==='review' ? `Check the result for ${b.projectName}` : b.action}</h2>
        {b.move==='review' && <p className="review-subject">{b.goal}</p>}
        <p className="morning-why">{b.why.replace(/^Due \d{4}-\d{2}-\d{2}\. /,'')}</p>
        <Results b={b} />
        {b.move==='delegate' && <CopyBrief b={b} key={b.revision} />}
        <a className={b.move==='delegate'?'brief-secondary':'brief-primary'} href={link(b)}>Review project and evidence</a>
        {d.comparison && <details className="quiet-details"><summary>Why this first?</summary><p>{d.comparison}</p></details>}
      </> : <Nothing d={d} />}
      <Changes d={d} at={at} />
    </div>
    <Agenda d={d}/>
  </section>;
}

type Detail = { data:ProjectIntel; busy:string|null; run:Run };
function BriefDetail({data,b,busy,run}:Detail & {b:DailyBrief}) {
  const [gap,setGap] = useState('');
  const [other,setOther] = useState('');
  const [confirm,setConfirm] = useState(false);
  const file = (op:string,value?:string) => void run(b.id,()=>intelApi.file(data.projectId,b.revision,op,value));
  const alternatives = data.daily?.briefs.filter(x => x.id !== b.id && x.prd) ?? [];
  const items = data.items.filter(i => b.itemIds.includes(i.id));
  return <Stack gap="sm" mt="xs">
    <Text size="sm">{b.why}</Text>
    <Results b={b} />
    <CopyBrief b={b} />
    {b.move === 'delegate' && b.actionable && <Group><Button disabled={!!busy} variant="default" onClick={()=>file('handed')}>I handed this off</Button><Text size="sm" c="dimmed">Copying alone starts nothing.</Text></Group>}
    {b.move === 'underway' && items.some(i=>i.sentAt) && <Group><Button disabled={!!busy} variant="default" onClick={()=>file('recall')}>Undo handoff record</Button></Group>}
    {!!b.pending?.length && <Stack gap="xs">
      {b.pending.map(q=><Text size="sm" key={q.id}>Requested, not agreed: {q.title}</Text>)}
      <Text size="sm">Use the project decisions below to accept or decline the request.</Text>
    </Stack>}
    {!b.pending?.length && b.activeIds.length > 0 && <details className="quiet-details" open={b.move==='review'}>
      <summary>Review the outcome</summary>
      <Stack mt="xs" gap="xs" data-intel-editing={gap || confirm ? 'true' : undefined}>
        <Text size="sm">Verify the whole outcome or return only what still needs work. This does not close a meeting promise.</Text>
        <Textarea value={gap} label="Remaining gap or missing proof" maxLength={1000} onChange={e=>setGap(e.currentTarget.value)} />
        <Group>
          <Button disabled={!!busy || !gap.trim()} onClick={()=>file('return',gap)}>Prepare just this gap</Button>
          <Button disabled={!!busy || !!gap.trim()} variant="default" onClick={()=>confirm ? file('verify') : setConfirm(true)}>{confirm?'Confirm I checked it':'Verify outcome'}</Button>
          {confirm && <Button variant="subtle" onClick={()=>setConfirm(false)}>Cancel</Button>}
        </Group>
      </Stack>
    </details>}
    <details className="quiet-details">
      <summary>Private sources and grouping ({items.length})</summary>
      <Stack mt="xs" gap="sm">
        {items.map(i => <div key={i.id}><Text size="sm" fw={600}>{i.title}</Text>
          {i.provenance.map((p,n)=><Text size="sm" c="dimmed" key={n}>{p.label}{p.quote && `: “${p.quote}”`}</Text>)}
        </div>)}
        {!b.pending?.length && items.length > 1 && <Group><Button disabled={!!busy} variant="default" onClick={()=>file('split')}>Keep these separate</Button></Group>}
        {!!b.prd && !!alternatives.length && <Group align="end" data-intel-editing={other ? 'true' : undefined}>
          <NativeSelect style={{minWidth:0,maxWidth:'100%'}} label="Combine with another deliverable" value={other} onChange={e=>setOther(e.currentTarget.value)} data={[{label:'Choose a deliverable',value:''}, ...alternatives.map(x=>({label:x.goal,value:x.revision}))]} />
          <Button variant="default" disabled={!!busy || !other} onClick={()=>file('combine',other)}>Combine</Button>
        </Group>}
      </Stack>
    </details>
  </Stack>;
}
export function ProjectBriefs(props:Detail) {
  const d = props.data.daily;
  if (!d?.briefs.length) return null;
  return <section className="project-briefs" aria-label="Current deliverables"><Stack className="panel-body" gap="md">
    {d.lead ? <div className="brief-lead"><div className="brief-byline"><MoveMark move={d.lead.move}/>{d.lead.due && <Due date={d.lead.due}/>}</div><h2>{d.lead.move==='review'?d.lead.goal:d.lead.action}</h2><BriefDetail {...props} b={d.lead} key={d.lead.revision}/></div> : <Nothing d={d}/>}
    {d.briefs.filter(b=>b.id!==d.lead?.id).map(b => <details key={b.revision} className="quiet-details"><summary><span>{b.action}</span>{b.due && <Due date={b.due}/>}</summary><BriefDetail {...props} b={b}/></details>)}
    <Coverage d={d}/>
  </Stack></section>;
}
