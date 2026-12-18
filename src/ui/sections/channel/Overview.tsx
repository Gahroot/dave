import { useState } from "react";
import { Alert, Button, Group, Stack, Text, Textarea } from "@mantine/core";
import { Lock } from "lucide-react";
import type { ChannelDetail, Fact } from "../../../channels/types.ts";
import { channelsApi } from "../../channels-api.ts";
import { BASIS_LABELS, clientSections, PARTY_LABELS, shortDate } from "../../channels-model.ts";
import { channelLink } from "../../navigation.ts";
import { LineList, Section, useAction, WhyButton } from "./parts.tsx";

/** The 20-second catch-up and the lines behind it. Every line can say why. */
export function Overview({ detail }: { detail: ChannelDetail }) {
  const u = detail.understanding;
  const since = u.changedSince.since ? `since you last looked (${shortDate(u.changedSince.since)})` : "recently";
  const cov = u.coverage;
  return <Stack gap="md" className="overview">
    <section className="app-panel headline" aria-label="Where this stands">
      <div className="panel-body">
        <Text className="headline-text">{u.headline || "DAVE has nothing to summarise yet. Tell it where things stand, or add sources."}</Text>
        {u.provisional && !/provisional/i.test(u.headline) && <Text size="sm" c="dimmed">Provisional{u.provisionalWhy ? `: ${u.provisionalWhy}` : "."}</Text>}
        {(cov.unavailable > 0 || cov.partial > 0 || cov.missing > 0) && <div className="portfolio-check" data-check={cov.unavailable ? "unchecked" : "partial"}>
          {cov.unavailable + cov.partial} source{cov.unavailable + cov.partial === 1 ? "" : "s"} could not be fully read{cov.missing ? `, ${cov.missing} missing` : ""}.
          {cov.affected.length > 0 && <> Affects: {cov.affected.map(a => a.conclusion).join("; ")}.</>} <a href={channelLink(detail.channel.id, "sources")}>Sources</a>
        </div>}
        <dl className="headline-facts">
          {u.objective && <><dt>Objective</dt><dd>{u.objective.text} <WhyButton line={u.objective} detail={detail} /></dd></>}
          {u.homeRun && <><dt>Home run</dt><dd>{u.homeRun.text} <WhyButton line={u.homeRun} detail={detail} /></dd></>}
          {u.direction.length > 0 && <><dt>Direction</dt><dd>{u.direction.map((d, i) => <span key={i} className="headline-line">{d.text} <WhyButton line={d} detail={detail} /></span>)}</dd></>}
          {u.nonGoals.length > 0 && <><dt>Not doing</dt><dd>{u.nonGoals.map((d, i) => <span key={i} className="headline-line">{d.text}</span>)}</dd></>}
          {u.phases.map(p => p.acceptance && <span key={p.phase.id} className="headline-phase"><dt>{p.phase.name}</dt><dd>{p.acceptance.summary}{p.acceptance.qualifier && <span className="why-detail">{p.acceptance.qualifier}</span>}</dd></span>)}
        </dl>
      </div>
    </section>
    <div className="overview-grid">
      <Section id="ov-needs" title="Needs you"><LineList label="Needs you" lines={u.needsMe} detail={detail} empty="No action needed from you right now." /></Section>
      <Section id="ov-waiting" title="Waiting on others"><LineList label="Waiting on others" lines={u.waitingOn} detail={detail} empty="Nothing is waiting on anyone else." /></Section>
      <Section id="ov-changed" title={`What changed ${since}`}><LineList label="What changed" lines={u.changedSince.lines} detail={detail} empty="Nothing material changed." /></Section>
      <Section id="ov-wait" title="Can wait" tone="quiet"><LineList label="Can wait" lines={u.canWait} detail={detail} empty="Nothing set aside." /></Section>
      <Section id="ov-risks" title="Risks"><LineList label="Risks" lines={u.risks} detail={detail} empty="No risks recorded." /></Section>
      <Section id="ov-unsure" title="Still uncertain"><LineList label="Still uncertain" lines={u.uncertainties} detail={detail} empty="Nothing open that would change the picture." /></Section>
    </div>
  </Stack>;
}

/** Client intelligence from facts by kind. Correcting a line locks it: re-review never overwrites it. */
export function ClientView({ detail, onDetail }: { detail: ChannelDetail; onDetail: (d: ChannelDetail) => void }) {
  const sections = clientSections(detail.facts);
  return <Stack gap="md">
    {sections.map(s => <Section key={s.id} id={`client-${s.id}`} title={s.title}>
      {s.facts.length ? <ul className="fact-list">{s.facts.map(f => <FactRow key={f.id} fact={f} detail={detail} onDetail={onDetail} />)}</ul> : <Text size="sm" c="dimmed">{s.empty}</Text>}
    </Section>)}
  </Stack>;
}

export function FactRow({ fact, detail, onDetail }: { fact: Fact; detail: ChannelDetail; onDetail: (d: ChannelDetail) => void }) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(fact.text);
  const { busy, error, run } = useAction();
  const save = async (patch: Parameters<typeof channelsApi.patchFact>[2]) => {
    const next = await run(() => channelsApi.patchFact(detail.channel.id, fact.id, patch));
    if (next) { onDetail(next); setEditing(false); }
  };
  return <li className="fact" data-basis={fact.basis}>
    {editing ? <form onSubmit={e => { e.preventDefault(); void save({ text: text.trim() }); }}><Stack gap="xs">
      <Textarea aria-label="Correct this line" autosize minRows={2} value={text} onChange={e => setText(e.currentTarget.value)} data-autofocus />
      <Group gap="xs"><Button type="submit" size="xs" loading={busy} disabled={!text.trim()}>Save correction</Button><Button size="xs" variant="default" onClick={() => { setEditing(false); setText(fact.text); }}>Cancel</Button></Group>
    </Stack></form> : <span className="fact-text">{fact.text}</span>}
    <span className="line-meta">
      <span>{BASIS_LABELS[fact.basis]}</span>
      {fact.party && <span className="row-sep">{PARTY_LABELS[fact.party]}</span>}
      {fact.status === "future_phase" && <span className="row-sep">Future phase</span>}
      {fact.private && <span className="row-sep">Private</span>}
      {fact.locked && <span className="row-sep fact-locked"><Lock size={12} aria-hidden="true" /> Corrected by you</span>}
      <WhyButton line={{ refs: [fact.id], why: null }} detail={detail} />
      {!editing && <button type="button" className="why-button" onClick={() => setEditing(true)}>Correct</button>}
      {!editing && fact.status === "current" && <button type="button" className="why-button" disabled={busy} onClick={() => void save({ status: "dismissed", statusReason: "Set aside by the owner" })}>Set aside</button>}
    </span>
    {error && <Alert color="red" role="alert">{error}</Alert>}
  </li>;
}
