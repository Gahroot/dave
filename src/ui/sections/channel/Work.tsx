import { useCallback, useEffect, useState } from "react";
import { Alert, Button, Group, Modal, MultiSelect, NativeSelect, SegmentedControl, Stack, Text, Textarea, TextInput } from "@mantine/core";
import { BellOff, BellRing, History, Lock, Pencil, Sparkles, Wand2 } from "lucide-react";
import type { Brief, BriefStatus, ChannelDetail, ConsolidateResponse, FeedbackItem, Reminder } from "../../../channels/types.ts";
import { channelsApi } from "../../channels-api.ts";
import { BRIEF_CHOICES, BRIEF_STATUS_LABELS, briefText, feedbackGroups, FEEDBACK_CLASS_LABELS, lineages, options, shortDate } from "../../channels-model.ts";
import { BRIEF_STATUS } from "../../status.ts";
import { StatusMark } from "../../components/Status.tsx";
import { CopyText } from "../../components/CopyText.tsx";
import { DaveLoading } from "../../atmosphere/DaveStates.tsx";
import { AskMarkdown } from "../ask/AskMarkdown.tsx";
import { errorText, Section, useAction } from "./parts.tsx";

/** Coherent deliverables as briefs (goal + PRD), feedback turned into briefs, and the owner's own reminders. */
export function Work({ detail, onDetail }: { detail: ChannelDetail; onDetail: (d: ChannelDetail) => void }) {
  const id = detail.channel.id;
  const [briefs, setBriefs] = useState<Brief[] | null>(null);
  const [all, setAll] = useState(false);
  const [loadError, setLoadError] = useState("");
  const load = useCallback(async (signal?: AbortSignal) => {
    try { const r = await channelsApi.briefs(id, signal, all); if (!signal?.aborted) { setBriefs(r.briefs); setLoadError(""); } }
    catch (e) { if (!signal?.aborted) setLoadError(errorText(e)); }
  }, [id, all]);
  useEffect(() => { const ac = new AbortController(); void load(ac.signal); return () => ac.abort(); }, [load]);
  const replace = (b: Brief) => setBriefs(list => list ? [b, ...list.filter(x => x.id !== b.id && (all || x.lineageId !== b.lineageId))] : [b]);
  return <Stack gap="md">
    <Consolidate detail={detail} onResult={r => setBriefs(list => [...r.briefs, ...(list ?? []).filter(x => !r.briefs.some(b => b.lineageId === x.lineageId))])} />
    <Section id="work-briefs" title="Briefs" note="A standalone goal and PRD for each coherent deliverable. Drafts never authorise or start anything."
      actions={<><DraftBrief channelId={id} onBrief={replace} /><Button size="sm" variant="subtle" color="dark" leftSection={<History size={14} aria-hidden="true" />} onClick={() => setAll(a => !a)}>{all ? "Latest versions only" : "Show version history"}</Button></>}>
      {loadError && <Alert color="red" role="alert">{loadError}</Alert>}
      {!briefs && !loadError && <DaveLoading line="Fetching briefs…" rows={2} />}
      {briefs && !briefs.length && <Text size="sm" c="dimmed">No briefs yet. Turn feedback into briefs above, or draft one from what DAVE understands.</Text>}
      {briefs && briefs.length > 0 && <ul className="brief-list">{lineages(briefs).map(l => <BriefCard key={l.latest.lineageId} brief={l.latest} older={l.older} channelId={id} onBrief={replace} />)}</ul>}
    </Section>
    <FeedbackBreakdown channelId={id} />
    <Reminders detail={detail} onDetail={onDetail} />
  </Stack>;
}

function Consolidate({ detail, onResult }: { detail: ChannelDetail; onResult: (r: ConsolidateResponse) => void }) {
  const [text, setText] = useState(""), [recs, setRecs] = useState<string[]>([]), [docs, setDocs] = useState<string[]>([]);
  const [result, setResult] = useState<ConsolidateResponse | null>(null);
  const { busy, error, run } = useAction();
  const meetings = detail.sources.filter(s => s.kind === "meeting" && !s.removedAt);
  const documents = detail.sources.filter(s => s.kind === "document" && !s.removedAt);
  const go = async () => {
    const r = await run(() => channelsApi.consolidate(detail.channel.id, { text: text.trim() || undefined, recordingIds: recs.length ? recs : undefined, documentIds: docs.length ? docs : undefined }));
    if (r) { setResult(r); onResult(r); setText(""); }
  };
  return <Section id="work-feedback" title="Turn feedback into briefs" note="Paste comments, or pick a review meeting or document. Related comments are grouped by the underlying problem.">
    <form onSubmit={e => { e.preventDefault(); void go(); }}><Stack gap="sm">
      <Textarea aria-label="Feedback" placeholder="Paste the client's comments, your notes from the review…" autosize minRows={3} maxRows={14} value={text} onChange={e => setText(e.currentTarget.value)} />
      {(meetings.length > 0 || documents.length > 0) && <Group grow align="flex-start">
        {meetings.length > 0 && <MultiSelect label="From meetings" data={meetings.map(m => ({ value: m.ref, label: m.label }))} value={recs} onChange={setRecs} clearable />}
        {documents.length > 0 && <MultiSelect label="From documents" data={documents.map(d => ({ value: d.ref, label: d.label }))} value={docs} onChange={setDocs} clearable />}
      </Group>}
      <Group><Button type="submit" leftSection={<Wand2 size={16} aria-hidden="true" />} loading={busy} disabled={!text.trim() && !recs.length && !docs.length}>Turn into briefs</Button></Group>
    </Stack></form>
    {error && <Alert color="red" role="alert" mt="xs">{error}</Alert>}
    {result && <Text size="sm" mt="sm" role="status">{result.summary}{!result.interpreted ? " (Saved without interpretation: DAVE's model was unavailable.)" : ""}</Text>}
  </Section>;
}

function DraftBrief({ channelId, onBrief }: { channelId: string; onBrief: (b: Brief) => void }) {
  const [open, setOpen] = useState(false), [title, setTitle] = useState(""), [instruction, setInstruction] = useState("");
  const { busy, error, run } = useAction();
  const go = async () => { const b = await run(() => channelsApi.draftBrief(channelId, { title: title.trim() || null, instruction: instruction.trim() })); if (b) { onBrief(b); setOpen(false); setTitle(""); setInstruction(""); } };
  return <>
    <Button size="sm" variant="default" leftSection={<Sparkles size={14} aria-hidden="true" />} onClick={() => setOpen(true)}>Draft a brief</Button>
    <Modal opened={open} onClose={() => setOpen(false)} title="Draft a brief" centered size="lg">
      <form onSubmit={e => { e.preventDefault(); void go(); }}><Stack gap="sm">
        <TextInput label="Title (optional)" value={title} onChange={e => setTitle(e.currentTarget.value)} />
        <Textarea label="What should it cover?" required placeholder="Finish the export totals fix so Phase 1 can be signed off." autosize minRows={3} value={instruction} onChange={e => setInstruction(e.currentTarget.value)} />
        {error && <Alert color="red" role="alert">{error}</Alert>}
        <Group justify="flex-end"><Button variant="default" onClick={() => setOpen(false)}>Cancel</Button><Button type="submit" loading={busy} disabled={!instruction.trim()}>Draft</Button></Group>
      </Stack></form>
    </Modal>
  </>;
}

function BriefCard({ brief, older, channelId, onBrief }: { brief: Brief; older: Brief[]; channelId: string; onBrief: (b: Brief) => void }) {
  const [instruction, setInstruction] = useState("");
  const [editing, setEditing] = useState(false);
  const [goal, setGoal] = useState(brief.goal), [prd, setPrd] = useState(brief.prd);
  const { busy, error, run } = useAction();
  useEffect(() => { setGoal(brief.goal); setPrd(brief.prd); }, [brief]);
  const setStatus = async (status: BriefStatus) => { const b = await run(() => channelsApi.patchBrief(channelId, brief.id, { status })); if (b) onBrief(b); };
  const revise = async () => { const b = await run(() => channelsApi.reviseBrief(channelId, brief.id, instruction.trim())); if (b) { onBrief(b); setInstruction(""); } };
  const saveEdit = async () => { const b = await run(() => channelsApi.patchBrief(channelId, brief.id, { goal: goal.trim(), prd })); if (b) { onBrief(b); setEditing(false); } };
  return <li className="brief" data-status={brief.status}>
    <div className="outcome-head"><strong className="brief-title">{brief.title}</strong><StatusMark spec={BRIEF_STATUS[brief.status]}>{BRIEF_STATUS_LABELS[brief.status]}</StatusMark></div>
    <div className="line-meta"><span>Version {brief.version}</span><span className="row-sep">{shortDate(brief.updatedAt)}</span>{brief.ownerEdited && <span className="row-sep">Edited by you</span>}</div>
    {brief.changeNote && <Text size="sm" c="dimmed">What changed: {brief.changeNote}</Text>}
    <Text className="brief-goal"><strong>Goal: </strong>{brief.goal}</Text>
    <details className="quiet-details"><summary>Read the PRD</summary><div className="package-body"><AskMarkdown text={brief.prd} sources={[]} /></div></details>
    <Group gap="xs" align="flex-end" wrap="wrap">
      <CopyText text={briefText(brief)} label="Copy goal and PRD" size="xs" />
      {brief.status !== "superseded" && <NativeSelect size="xs" aria-label="Status" value={brief.status} onChange={e => void setStatus(e.currentTarget.value as BriefStatus)} data={options(BRIEF_STATUS_LABELS, BRIEF_CHOICES)} disabled={busy} />}
      <Button size="xs" variant="subtle" color="dark" leftSection={<Pencil size={14} aria-hidden="true" />} onClick={() => setEditing(true)}>Edit goal and PRD</Button>
    </Group>
    {brief.status !== "superseded" && <form onSubmit={e => { e.preventDefault(); void revise(); }}><Group gap="xs" align="flex-end">
      <TextInput size="sm" className="grow" label="Revise it" placeholder="Drop the dashboard; add the CSV edge cases from Friday." value={instruction} onChange={e => setInstruction(e.currentTarget.value)} />
      <Button size="sm" type="submit" variant="default" loading={busy} disabled={!instruction.trim()}>Revise</Button></Group></form>}
    {error && <Alert color="red" role="alert">{error}</Alert>}
    {older.length > 0 && <details className="quiet-details"><summary>Earlier versions ({older.length})</summary><ul className="effect-list">{older.map(o => <li key={o.id}>Version {o.version}, {shortDate(o.updatedAt)}: {o.goal}{o.changeNote && <span className="why-detail">{o.changeNote}</span>}</li>)}</ul></details>}
    <Modal opened={editing} onClose={() => setEditing(false)} title="Edit brief" size="xl" centered>
      <form onSubmit={e => { e.preventDefault(); void saveEdit(); }}><Stack gap="sm">
        <Textarea label="Goal" autosize minRows={2} value={goal} onChange={e => setGoal(e.currentTarget.value)} />
        <Textarea label="PRD (Markdown)" autosize minRows={10} maxRows={30} value={prd} onChange={e => setPrd(e.currentTarget.value)} className="mono" />
        {error && <Alert color="red" role="alert">{error}</Alert>}
        <Group justify="flex-end"><Button variant="default" onClick={() => setEditing(false)}>Cancel</Button><Button type="submit" loading={busy} disabled={!goal.trim()}>Save</Button></Group>
      </Stack></form>
    </Modal>
  </li>;
}

/** The private breakdown of individual comments, only on request. */
function FeedbackBreakdown({ channelId }: { channelId: string }) {
  const [items, setItems] = useState<FeedbackItem[] | null>(null);
  const { busy, error, run } = useAction();
  return <details className="app-panel panel-disclosure" onToggle={e => { if ((e.currentTarget as HTMLDetailsElement).open && !items) void run(() => channelsApi.feedback(channelId)).then(r => r && setItems(r.items)); }}>
    <summary><Lock size={14} aria-hidden="true" /> Feedback breakdown (private)</summary>
    <div className="panel-disclosure-body">
      {busy && <DaveLoading line="Grouping comments…" rows={2} />}
      {error && <Alert color="red" role="alert">{error}</Alert>}
      {items && !items.length && <Text size="sm" c="dimmed">No feedback recorded.</Text>}
      {items && items.length > 0 && <ul className="feedback-groups">{feedbackGroups(items).map(g => <li key={g.key}><Text size="sm" fw={600}>{FEEDBACK_CLASS_LABELS[g.classification]} ({g.items.length})</Text>
        <ul className="effect-list">{g.items.map(i => <li key={i.id}>{i.text}{i.refs[0] && <span className="why-detail">{i.refs[0].label}</span>}</li>)}</ul></li>)}</ul>}
    </div>
  </details>;
}

/** Only owner-created reminders and quiet rules. */
function Reminders({ detail, onDetail }: { detail: ChannelDetail; onDetail: (d: ChannelDetail) => void }) {
  const [kind, setKind] = useState<Reminder["kind"]>("remind"), [text, setText] = useState(""), [due, setDue] = useState(""), [until, setUntil] = useState(""), [unless, setUnless] = useState("");
  const { busy, error, run } = useAction();
  const id = detail.channel.id;
  const add = async () => {
    const d = await run(() => channelsApi.addReminder(id, { kind, text: text.trim(), dueAt: due || null, untilText: until.trim() || null, unlessText: unless.trim() || null }));
    if (d) { onDetail(d); setText(""); setDue(""); setUntil(""); setUnless(""); }
  };
  const set = (r: Reminder, state: Reminder["state"]) => void run(() => channelsApi.setReminder(id, r.id, state)).then(d => d && onDetail(d));
  const live = detail.reminders.filter(r => r.state === "active" || r.state === "acknowledged");
  return <Section id="work-reminders" title="Your reminders and quiet rules" note="DAVE only reminds you about what you ask for. Quiet rules hold back routine mentions but keep the exception.">
    {live.length ? <ul className="reminder-list">{live.map(r => <li key={r.id}>
      {r.kind === "quiet" ? <BellOff size={14} aria-hidden="true" /> : <BellRing size={14} aria-hidden="true" />}
      <span>{r.text}{r.dueAt && <span className="why-detail">{shortDate(r.dueAt)}</span>}{r.untilText && <span className="why-detail">Until {r.untilText}</span>}{r.unlessText && <span className="why-detail">Unless {r.unlessText}</span>}</span>
      <Group gap={2}>
        {r.kind === "remind" && r.state === "active" && <Button size="xs" variant="subtle" color="dark" disabled={busy} onClick={() => set(r, "acknowledged")}>Got it</Button>}
        {r.kind === "remind" && <Button size="xs" variant="subtle" color="dark" disabled={busy} onClick={() => set(r, "done")}>Done</Button>}
        <Button size="xs" variant="subtle" color="dark" disabled={busy} onClick={() => set(r, "cancelled")}>{r.kind === "quiet" ? "Lift" : "Cancel"}</Button>
      </Group>
    </li>)}</ul> : <Text size="sm" c="dimmed">None. You can also just tell DAVE: “Remind me Monday”, or “Don't raise it until the sample comes in.”</Text>}
    <form onSubmit={e => { e.preventDefault(); void add(); }} className="reminder-form"><Stack gap="xs">
      <SegmentedControl size="xs" value={kind} onChange={v => setKind(v as Reminder["kind"])} data={[{ value: "remind", label: "Remind me" }, { value: "quiet", label: "Keep quiet about" }]} />
      <Group gap="xs" align="flex-end" wrap="wrap">
        <TextInput size="sm" className="grow" aria-label="What" placeholder={kind === "remind" ? "Check the new sample" : "The export totals"} value={text} onChange={e => setText(e.currentTarget.value)} />
        {kind === "remind" ? <TextInput size="sm" type="date" aria-label="When" value={due} onChange={e => setDue(e.currentTarget.value)} />
          : <><TextInput size="sm" aria-label="Until" placeholder="until the sample comes in" value={until} onChange={e => setUntil(e.currentTarget.value)} /><TextInput size="sm" aria-label="Unless" placeholder="unless Thursday is at risk" value={unless} onChange={e => setUnless(e.currentTarget.value)} /></>}
        <Button size="sm" type="submit" variant="default" loading={busy} disabled={!text.trim()}>Add</Button>
      </Group>
    </Stack></form>
    {error && <Alert color="red" role="alert" mt="xs">{error}</Alert>}
  </Section>;
}
