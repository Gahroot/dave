import { useCallback, useEffect, useState } from "react";
import { Alert, Button, Checkbox, Group, Modal, NativeSelect, SegmentedControl, Stack, Text, Textarea, TextInput } from "@mantine/core";
import { FileSearch, FileText, Plus, Undo2 } from "lucide-react";
import { STAGES, type AcceptanceView, type ChannelDetail, type DecisionKind, type EvidenceKind, type EvidenceResult, type Outcome, type OutcomeBasis, type ReviewPackage, type Stage } from "../../../channels/types.ts";
import { channelsApi, type Acceptance as AcceptanceData, type OutcomeInput } from "../../channels-api.ts";
import { portfolioChanged } from "../../channels-store.tsx";
import { DECISION_LABELS, EVIDENCE_KIND_LABELS, EVIDENCE_RESULT_LABELS, options, OUTCOME_BASIS_LABELS, PARTY_LABELS, shortDate, STAGE_LABELS } from "../../channels-model.ts";
import { DECISION_KIND, VERIFICATION } from "../../status.ts";
import { StatusMark } from "../../components/Status.tsx";
import { CopyText } from "../../components/CopyText.tsx";
import { DaveLoading } from "../../atmosphere/DaveStates.tsx";
import { AskMarkdown } from "../ask/AskMarkdown.tsx";
import { errorText, LineList, Section, useAction } from "./parts.tsx";

type Dialog = { kind: "outcome"; outcome: Outcome | null; phaseId: string | null } | { kind: "evidence"; outcome: Outcome } | { kind: "decision"; outcome: Outcome } | null;

/** Agreed outcomes by phase, what the evidence shows, client decisions (a separate count), and the path to sign-off. */
export function Acceptance({ detail, onDetail }: { detail: ChannelDetail; onDetail: (d: ChannelDetail) => void }) {
  const id = detail.channel.id;
  const [data, setData] = useState<AcceptanceData | null>(null);
  const [loadError, setLoadError] = useState("");
  const [dialog, setDialog] = useState<Dialog>(null);
  const [notes, setNotes] = useState<string[]>([]);
  const { busy, error, run } = useAction();
  const load = useCallback(async (signal?: AbortSignal) => {
    try { const d = await channelsApi.acceptance(id, signal); if (!signal?.aborted) { setData(d); setLoadError(""); } }
    catch (e) { if (!signal?.aborted) setLoadError(errorText(e)); }
  }, [id]);
  useEffect(() => { const ac = new AbortController(); void load(ac.signal); return () => ac.abort(); }, [load, detail.phases.length]);
  const got = (d: AcceptanceData | null) => { if (d) { setData(d); portfolioChanged(); } };
  const docs = detail.sources.filter(s => s.kind === "document" && !s.removedAt);

  if (loadError) return <Alert color="red" role="alert" title="Acceptance did not load">{loadError}</Alert>;
  if (!data) return <DaveLoading line="Lining up outcomes and evidence…" />;
  return <Stack gap="md">
    {error && <Alert color="red" role="alert">{error}</Alert>}
    {notes.length > 0 && <Alert color="gray" title="From the documents" withCloseButton onClose={() => setNotes([])}><ul className="effect-list">{notes.map(n => <li key={n}>{n}</li>)}</ul></Alert>}
    <Group gap="xs">
      <Button leftSection={<Plus size={16} aria-hidden="true" />} onClick={() => setDialog({ kind: "outcome", outcome: null, phaseId: data.phases[0]?.phase?.id ?? null })}>Add outcome</Button>
      {docs.length > 0 && <Button variant="default" leftSection={<FileSearch size={16} aria-hidden="true" />} loading={busy}
        onClick={() => void run(() => channelsApi.extractAcceptance(id, { documentIds: docs.map(d => d.ref) })).then(r => { if (r) { got(r); setNotes(r.notes); } })}>Draft outcomes from documents</Button>}
      <AddPhase detail={detail} onDetail={onDetail} />
    </Group>
    {!data.phases.length && <Text c="dimmed">No outcomes yet. Add the agreed outcomes, or draft them from a scope document. Only agreed outcomes are counted.</Text>}
    {data.phases.map(view => <PhaseBlock key={view.phase?.id ?? "none"} view={view} detail={detail} busy={busy}
      onEdit={o => setDialog({ kind: "outcome", outcome: o, phaseId: o.phaseId })}
      onEvidence={o => setDialog({ kind: "evidence", outcome: o })}
      onDecision={o => setDialog({ kind: "decision", outcome: o })}
      onUndoDecision={o => o.decision && void run(() => channelsApi.undoDecision(id, o.decision!.id)).then(got)}
      onRemove={o => void run(() => channelsApi.patchOutcome(id, o.id, { status: "removed" })).then(got)} />)}
    <OutcomeDialog dialog={dialog?.kind === "outcome" ? dialog : null} detail={detail} onClose={() => setDialog(null)} onSaved={got} />
    <EvidenceDialog outcome={dialog?.kind === "evidence" ? dialog.outcome : null} channelId={id} onClose={() => setDialog(null)} onSaved={got} />
    <DecisionDialog outcome={dialog?.kind === "decision" ? dialog.outcome : null} channelId={id} onClose={() => setDialog(null)} onSaved={got} />
  </Stack>;
}

function PhaseBlock({ view, detail, busy, onEdit, onEvidence, onDecision, onUndoDecision, onRemove }: {
  view: AcceptanceView; detail: ChannelDetail; busy: boolean;
  onEdit: (o: Outcome) => void; onEvidence: (o: Outcome) => void; onDecision: (o: Outcome) => void; onUndoDecision: (o: Outcome) => void; onRemove: (o: Outcome) => void;
}) {
  const key = view.phase?.id ?? "none";
  const count = view.count;
  return <Section id={`phase-${key}`} title={view.phase ? `${view.phase.name} · ${STAGE_LABELS[view.phase.stage]}` : "Outcomes without a phase"}
    note={<>{count.summary}{count.qualifier && <> {count.qualifier}</>}</>}
    actions={<ReviewPackageButton channelId={detail.channel.id} phaseId={view.phase?.id ?? null} />}>
    <Stack gap="md">
      <div className="count-strip" role="group" aria-label="Counts">
        <span><strong>{count.verified}</strong> of <strong>{count.agreed}</strong> verified</span>
        {count.failing > 0 && <StatusMark spec={VERIFICATION.failing}><strong>{count.failing}</strong> failing</StatusMark>}
        <span>Client accepted <strong>{count.accepted}</strong></span>
        {count.deferred > 0 && <span><strong>{count.deferred}</strong> deferred</span>}
      </div>
      {view.outcomes.length ? <ol className="outcome-list">{view.outcomes.map(o => <OutcomeRow key={o.id} o={o} busy={busy} onEdit={onEdit} onEvidence={onEvidence} onDecision={onDecision} onUndoDecision={onUndoDecision} onRemove={onRemove} />)}</ol>
        : <Text size="sm" c="dimmed">No agreed outcomes in this phase yet.</Text>}
      {view.exceptions.length > 0 && <div><Text fw={600} size="sm">Exceptions</Text><LineList label="Exceptions" lines={view.exceptions} detail={detail} empty="" /></div>}
      {view.path.length > 0 && <div><Text fw={600} size="sm">Path to sign-off</Text><LineList label="Path to sign-off" lines={view.path} detail={detail} empty="" /></div>}
      {view.outside.length > 0 && <details className="quiet-details"><summary>Outside this count ({view.outside.length})</summary>
        <ul className="outcome-list is-outside">{view.outside.map(o => <li key={o.id}><span>{o.label && <strong>{o.label} </strong>}{o.promise}</span><span className="why-detail">{OUTCOME_BASIS_LABELS[o.basis]}. Visible, never counted.</span>
          <Group gap={4}><Button size="xs" variant="subtle" color="dark" onClick={() => onEdit(o)}>Edit</Button></Group></li>)}</ul>
      </details>}
    </Stack>
  </Section>;
}

function OutcomeRow({ o, busy, onEdit, onEvidence, onDecision, onUndoDecision, onRemove }: { o: Outcome; busy: boolean } & Pick<Parameters<typeof PhaseBlock>[0], "onEdit" | "onEvidence" | "onDecision" | "onUndoDecision" | "onRemove">) {
  return <li className="outcome" data-verification={o.verification}>
    <div className="outcome-head">
      <span className="outcome-promise">{o.label && <strong className="outcome-label">{o.label}</strong>}{o.promise}</span>
      <StatusMark spec={VERIFICATION[o.verification]}>{VERIFICATION[o.verification].label}</StatusMark>
    </div>
    <Text size="sm" c="dimmed">{o.verificationWhy}</Text>
    <div className="line-meta">
      <span>{OUTCOME_BASIS_LABELS[o.basis]}</span>
      {o.demonstration && <span className="row-sep">Shown by: {o.demonstration}{o.demonstrationSuggested ? " (DAVE's suggestion)" : ""}</span>}
      {o.reviewer && <span className="row-sep">Reviewer: {o.reviewer}</span>}
      {o.reviewWindow && <span className="row-sep">Review window: {o.reviewWindow}</span>}
      {o.dependencies.map(d => <span key={d.text} className="row-sep">Depends on {PARTY_LABELS[d.party].toLowerCase()}: {d.text}</span>)}
    </div>
    {o.decision && <div className="outcome-decision"><StatusMark spec={DECISION_KIND[o.decision.kind]}>{DECISION_LABELS[o.decision.kind]}{o.decision.by ? ` by ${o.decision.by}` : ""}, {shortDate(o.decision.at)}</StatusMark>
      <span className="why-detail">{o.decision.basis === "documented" ? "Documented" : "Your account"}{o.decision.conditions ? ` · ${o.decision.conditions}` : ""}</span>
      <Button size="xs" variant="subtle" color="dark" leftSection={<Undo2 size={14} aria-hidden="true" />} disabled={busy} onClick={() => onUndoDecision(o)}>Undo decision</Button></div>}
    {o.refs.length > 0 && <ul className="why-list evidence-refs" aria-label="Evidence and references">{o.refs.map((r, i) => <li key={i}>{r.link ? <a href={r.link}>{r.label}</a> : <strong>{r.label}</strong>}{r.locator && <span className="why-detail">{r.locator}</span>}</li>)}</ul>}
    <Group gap={4}>
      <Button size="xs" variant="default" disabled={busy} onClick={() => onEvidence(o)}>Add evidence</Button>
      <Button size="xs" variant="default" disabled={busy} onClick={() => onDecision(o)}>Record client decision</Button>
      <Button size="xs" variant="subtle" color="dark" disabled={busy} onClick={() => onEdit(o)}>Edit</Button>
      <Button size="xs" variant="subtle" color="dark" disabled={busy} onClick={() => onRemove(o)}>Remove</Button>
    </Group>
  </li>;
}

function OutcomeDialog({ dialog, detail, onClose, onSaved }: { dialog: { outcome: Outcome | null; phaseId: string | null } | null; detail: ChannelDetail; onClose: () => void; onSaved: (d: AcceptanceData | null) => void }) {
  const o = dialog?.outcome ?? null;
  const [f, setF] = useState<OutcomeInput>({ promise: "", basis: "agreed" });
  const { busy, error, run } = useAction();
  useEffect(() => { if (dialog) setF(o ? { phaseId: o.phaseId, label: o.label, promise: o.promise, basis: o.basis, demonstration: o.demonstration, reviewer: o.reviewer, reviewWindow: o.reviewWindow } : { phaseId: dialog.phaseId, promise: "", basis: detail.channel.kind === "internal" ? "internal" : "agreed" }); }, [dialog, o, detail.channel.kind]);
  const set = (patch: Partial<OutcomeInput>) => setF(x => ({ ...x, ...patch }));
  const save = async () => {
    const body = { ...f, label: f.label?.trim() || null, promise: f.promise.trim(), demonstration: f.demonstration?.trim() || null, reviewer: f.reviewer?.trim() || null, reviewWindow: f.reviewWindow?.trim() || null };
    const r = await run(() => o ? channelsApi.patchOutcome(detail.channel.id, o.id, body) : channelsApi.addOutcome(detail.channel.id, body));
    if (r) { onSaved(r); onClose(); }
  };
  return <Modal opened={!!dialog} onClose={onClose} title={o ? "Edit outcome" : "Add outcome"} centered size="lg">
    <form onSubmit={e => { e.preventDefault(); void save(); }}><Stack gap="sm">
      {detail.phases.length > 0 && <NativeSelect label="Phase" value={f.phaseId ?? ""} onChange={e => set({ phaseId: e.currentTarget.value || null })} data={[{ value: "", label: "No phase" }, ...detail.phases.map(p => ({ value: p.id, label: p.name }))]} />}
      <TextInput label="Clause or reference (optional)" placeholder="§2.2" value={f.label ?? ""} onChange={e => set({ label: e.currentTarget.value })} />
      <Textarea label="What the client should be able to do" required autosize minRows={2} value={f.promise} onChange={e => set({ promise: e.currentTarget.value })} />
      <NativeSelect label="Basis" description="Only agreed, your account or internal goals are counted." value={f.basis} onChange={e => set({ basis: e.currentTarget.value as OutcomeBasis })} data={options(OUTCOME_BASIS_LABELS)} />
      <TextInput label="How it will be shown (optional)" value={f.demonstration ?? ""} onChange={e => set({ demonstration: e.currentTarget.value })} />
      <Group grow><TextInput label="Reviewer (optional)" value={f.reviewer ?? ""} onChange={e => set({ reviewer: e.currentTarget.value })} /><TextInput label="Review window (optional)" value={f.reviewWindow ?? ""} onChange={e => set({ reviewWindow: e.currentTarget.value })} /></Group>
      {error && <Alert color="red" role="alert">{error}</Alert>}
      <Group justify="flex-end"><Button variant="default" onClick={onClose}>Cancel</Button><Button type="submit" loading={busy} disabled={!f.promise.trim()}>Save</Button></Group>
    </Stack></form>
  </Modal>;
}

function EvidenceDialog({ outcome, channelId, onClose, onSaved }: { outcome: Outcome | null; channelId: string; onClose: () => void; onSaved: (d: AcceptanceData | null) => void }) {
  const [kind, setKind] = useState<EvidenceKind>("demo"), [result, setResult] = useState<EvidenceResult>("pass");
  const [summary, setSummary] = useState(""), [version, setVersion] = useState(""), [environment, setEnvironment] = useState("");
  const [agreed, setAgreed] = useState<"yes" | "no" | "unknown">("unknown"), [mismatch, setMismatch] = useState("");
  const { busy, error, run } = useAction();
  useEffect(() => { if (outcome) { setSummary(""); setVersion(""); setEnvironment(""); setAgreed("unknown"); setMismatch(""); } }, [outcome]);
  const save = async () => {
    if (!outcome) return;
    const r = await run(() => channelsApi.addEvidence(channelId, { outcomeId: outcome.id, kind, result, summary: summary.trim(), version: version.trim() || null, environment: environment.trim() || null,
      appliesToAgreed: agreed === "unknown" ? null : agreed === "yes", mismatchWhy: agreed === "no" ? mismatch.trim() || null : null }));
    if (r) { onSaved(r); onClose(); }
  };
  return <Modal opened={!!outcome} onClose={onClose} title="Add evidence" centered size="lg">
    <form onSubmit={e => { e.preventDefault(); void save(); }}><Stack gap="sm">
      {outcome && <Text size="sm" c="dimmed">For: {outcome.promise}</Text>}
      <Group grow><NativeSelect label="Kind" value={kind} onChange={e => setKind(e.currentTarget.value as EvidenceKind)} data={options(EVIDENCE_KIND_LABELS)} />
        <NativeSelect label="Result" value={result} onChange={e => setResult(e.currentTarget.value as EvidenceResult)} data={options(EVIDENCE_RESULT_LABELS)} /></Group>
      <Textarea label="What was observed" required autosize minRows={2} value={summary} onChange={e => setSummary(e.currentTarget.value)} />
      <Group grow><TextInput label="Version (optional)" value={version} onChange={e => setVersion(e.currentTarget.value)} /><TextInput label="Environment (optional)" value={environment} onChange={e => setEnvironment(e.currentTarget.value)} /></Group>
      <div><Text size="sm" fw={500} mb={4}>Observed on the agreed version, environment and sample?</Text>
        <SegmentedControl value={agreed} onChange={v => setAgreed(v as typeof agreed)} data={[{ value: "yes", label: "Yes" }, { value: "no", label: "No" }, { value: "unknown", label: "Not sure" }]} /></div>
      {agreed === "no" && <TextInput label="What differs" description="Evidence from the wrong version never verifies an outcome." value={mismatch} onChange={e => setMismatch(e.currentTarget.value)} />}
      {error && <Alert color="red" role="alert">{error}</Alert>}
      <Group justify="flex-end"><Button variant="default" onClick={onClose}>Cancel</Button><Button type="submit" loading={busy} disabled={!summary.trim()}>Add evidence</Button></Group>
    </Stack></form>
  </Modal>;
}

function DecisionDialog({ outcome, channelId, onClose, onSaved }: { outcome: Outcome | null; channelId: string; onClose: () => void; onSaved: (d: AcceptanceData | null) => void }) {
  const [kind, setKind] = useState<DecisionKind>("accepted"), [by, setBy] = useState(""), [at, setAt] = useState(""), [conditions, setConditions] = useState("");
  const [documented, setDocumented] = useState(false);
  const { busy, error, run } = useAction();
  useEffect(() => { if (outcome) { setBy(""); setAt(new Date().toISOString().slice(0, 10)); setConditions(""); setDocumented(false); } }, [outcome]);
  const save = async () => {
    if (!outcome) return;
    const r = await run(() => channelsApi.addDecision(channelId, { outcomeId: outcome.id, phaseId: outcome.phaseId, kind, by: by.trim() || null, at: at || null, conditions: conditions.trim() || null, basis: documented ? "documented" : "owner_account" }));
    if (r) { onSaved(r); onClose(); }
  };
  return <Modal opened={!!outcome} onClose={onClose} title="Record client decision" centered size="lg">
    <form onSubmit={e => { e.preventDefault(); void save(); }}><Stack gap="sm">
      {outcome && <Text size="sm" c="dimmed">For: {outcome.promise}</Text>}
      <NativeSelect label="Decision" value={kind} onChange={e => setKind(e.currentTarget.value as DecisionKind)} data={options(DECISION_LABELS)} />
      <Group grow><TextInput label="Who decided" value={by} onChange={e => setBy(e.currentTarget.value)} /><TextInput type="date" label="When" value={at} onChange={e => setAt(e.currentTarget.value)} /></Group>
      <Textarea label="Conditions or exception (optional)" autosize minRows={2} value={conditions} onChange={e => setConditions(e.currentTarget.value)} />
      <Checkbox label="There is a written record (otherwise it is kept as your account)" checked={documented} onChange={e => setDocumented(e.currentTarget.checked)} />
      {error && <Alert color="red" role="alert">{error}</Alert>}
      <Group justify="flex-end"><Button variant="default" onClick={onClose}>Cancel</Button><Button type="submit" loading={busy}>Record decision</Button></Group>
    </Stack></form>
  </Modal>;
}

/** A draft review package: never sends, signs or closes anything. The client variant lists what it withheld. */
function ReviewPackageButton({ channelId, phaseId }: { channelId: string; phaseId: string | null }) {
  const [open, setOpen] = useState(false);
  const [variant, setVariant] = useState<ReviewPackage["variant"]>("private");
  const [pkg, setPkg] = useState<ReviewPackage | null>(null);
  const { busy, error, run } = useAction();
  const prepare = async (v: ReviewPackage["variant"]) => { setVariant(v); setPkg(null); const r = await run(() => channelsApi.reviewPackage(channelId, { phaseId, variant: v })); if (r) setPkg(r); };
  return <>
    <Button size="sm" variant="default" leftSection={<FileText size={16} aria-hidden="true" />} onClick={() => { setOpen(true); void prepare(variant); }}>Prepare review package</Button>
    <Modal opened={open} onClose={() => setOpen(false)} title="Review package (draft)" size="xl" centered>
      <Stack gap="sm">
        <SegmentedControl value={variant} onChange={v => void prepare(v as ReviewPackage["variant"])} data={[{ value: "private", label: "Private (for you)" }, { value: "client", label: "Client-ready" }]} />
        {busy && <DaveLoading line="Preparing the package…" />}
        {error && <Alert color="red" role="alert">{error}</Alert>}
        {pkg && <>
          <Text fw={600}>{pkg.title}</Text>
          {pkg.variant === "client" && <Alert color="gray" title="Left out of the client draft">{pkg.withheld.length ? <ul className="effect-list">{pkg.withheld.map(w => <li key={w}>{w}</li>)}</ul> : "Nothing was withheld."}</Alert>}
          <div className="package-body"><AskMarkdown text={pkg.markdown} sources={[]} /></div>
          <Group><CopyText text={pkg.markdown} label="Copy as Markdown" /></Group>
          <Text size="xs" c="dimmed">A draft. DAVE does not send it, sign anything or close any outcome.</Text>
        </>}
      </Stack>
    </Modal>
  </>;
}

function AddPhase({ detail, onDetail }: { detail: ChannelDetail; onDetail: (d: ChannelDetail) => void }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState(""), [stage, setStage] = useState<Stage>(detail.channel.kind === "internal" ? "internal" : "delivery");
  const { busy, error, run } = useAction();
  const save = async () => { const d = await run(() => channelsApi.addPhase(detail.channel.id, { name: name.trim(), stage })); if (d) { onDetail(d); setOpen(false); setName(""); portfolioChanged(); } };
  return <>
    <Button variant="subtle" color="dark" onClick={() => setOpen(true)}>Add phase</Button>
    <Modal opened={open} onClose={() => setOpen(false)} title="Add phase" centered>
      <form onSubmit={e => { e.preventDefault(); void save(); }}><Stack gap="sm">
        <TextInput label="Name" placeholder="Phase 2" required value={name} onChange={e => setName(e.currentTarget.value)} data-autofocus />
        <NativeSelect label="Stage" value={stage} onChange={e => setStage(e.currentTarget.value as Stage)} data={options(STAGE_LABELS, STAGES)} />
        {error && <Alert color="red" role="alert">{error}</Alert>}
        <Group justify="flex-end"><Button variant="default" onClick={() => setOpen(false)}>Cancel</Button><Button type="submit" loading={busy} disabled={!name.trim()}>Add phase</Button></Group>
      </Stack></form>
    </Modal>
  </>;
}
