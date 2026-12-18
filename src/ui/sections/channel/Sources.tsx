import { useEffect, useMemo, useRef, useState } from "react";
import { Alert, Button, Checkbox, Group, Modal, NativeSelect, Stack, Tabs, Text, TextInput } from "@mantine/core";
import { ArrowRightLeft, FolderGit2, Plus, RefreshCw, RotateCcw, ScanSearch, Search, Trash2, Undo2, Upload } from "lucide-react";
import type { Catalog, ChannelDetail, ChannelSource, LegacyPreview, Line, SourceRole } from "../../../channels/types.ts";
import { SOURCE_ROLES } from "../../../channels/types.ts";
import { channelsApi } from "../../channels-api.ts";
import { portfolioChanged, usePortfolio } from "../../channels-store.tsx";
import { activeSources, canRetry, COVERAGE_LABELS, COVERAGE_ORDER, coverageCounts, options, pickKey, picksToInput, removedSources, ROLE_LABELS, shortDate, SOURCE_KIND_LABELS, sourceLink, togglePick, type Pick_ } from "../../channels-model.ts";
import { COVERAGE_STATE } from "../../status.ts";
import { StatusMark } from "../../components/Status.tsx";
import { DaveLoading } from "../../atmosphere/DaveStates.tsx";
import { errorText, Section, useAction } from "./parts.tsx";

type Props = { detail: ChannelDetail; onDetail: (d: ChannelDetail) => void; setup?: boolean };

/** What this channel follows, what DAVE could read, and the change log. */
export function Sources({ detail, onDetail, setup = false }: Props) {
  const id = detail.channel.id;
  const { busy, error, run } = useAction();
  const sources = activeSources(detail.sources);
  const counts = coverageCounts(detail.sources);
  const [adding, setAdding] = useState(setup || sources.length === 0);
  const update = (d: ChannelDetail | null) => { if (d) { onDetail(d); portfolioChanged(); } };
  return <Stack gap="md">
    {setup && <Alert color="gray" title="Choose what this channel follows">Pick the code projects, documents and meetings that belong here. You can explain the situation at any time in Tell DAVE above, before or after adding sources.</Alert>}
    <Section id="src-coverage" title="Coverage" note="Selecting a source and DAVE understanding it are different things."
      actions={<Button variant="default" leftSection={<ScanSearch size={16} aria-hidden="true" />} loading={busy} disabled={!sources.length} onClick={() => void run(() => channelsApi.review(id)).then(update)}>Review sources</Button>}>
      <div className="count-strip coverage-strip" role="group" aria-label="Coverage">{COVERAGE_ORDER.map(state => <StatusMark key={state} spec={{ ...COVERAGE_STATE[state], tone: counts[state] ? COVERAGE_STATE[state].tone : "gray", spin: false }}><strong>{state === "selected" ? sources.length : counts[state]}</strong> {state === "selected" ? "selected" : COVERAGE_LABELS[state].toLowerCase()}</StatusMark>)}</div>
      {detail.coverage.notes.length > 0 && <ul className="effect-list">{detail.coverage.notes.map(n => <li key={n}>{n}</li>)}</ul>}
      {error && <Alert color="red" role="alert" mt="xs">{error}</Alert>}
    </Section>
    <Section id="src-list" title="Sources" actions={!adding && <Button leftSection={<Plus size={16} aria-hidden="true" />} onClick={() => setAdding(true)}>Add sources</Button>}>
      {sources.length ? <ul className="source-list">{sources.map(s => <SourceRow key={s.id} source={s} detail={detail} onDetail={update} />)}</ul>
        : <Text size="sm" c="dimmed">Nothing selected yet. DAVE works with what you tell it until you add sources.</Text>}
    </Section>
    {adding && <Picker detail={detail} onDetail={update} onDone={() => setAdding(false)} />}
    <Legacy channelId={id} onDetail={update} />
    <Changes detail={detail} onDetail={update} />
    {removedSources(detail.sources).length > 0 && <details className="app-panel panel-disclosure"><summary>Removed sources ({removedSources(detail.sources).length})</summary>
      <div className="panel-disclosure-body"><ul className="effect-list">{removedSources(detail.sources).map(s => <li key={s.id}>{s.label}<span className="why-detail">{SOURCE_KIND_LABELS[s.kind]} · removed {shortDate(s.removedAt)}. Not used as evidence.</span></li>)}</ul></div>
    </details>}
  </Stack>;
}

function SourceRow({ source, detail, onDetail }: { source: ChannelSource; detail: ChannelDetail; onDetail: (d: ChannelDetail | null) => void }) {
  const id = detail.channel.id;
  const [role, setRole] = useState<SourceRole>(source.role);
  const [note, setNote] = useState(source.roleNote ?? "");
  const [impact, setImpact] = useState<Line[] | null>(null);
  const [removing, setRemoving] = useState(false), [moving, setMoving] = useState(false), [target, setTarget] = useState("");
  const { busy, error, run } = useAction();
  const portfolio = usePortfolio();
  const others = portfolio.home?.cards.filter(c => c.channel.id !== id) ?? [];
  const dirty = role !== source.role || note.trim() !== (source.roleNote ?? "");
  const link = sourceLink(source);
  const openRemove = async () => { setRemoving(true); setImpact(null); const r = await run(() => channelsApi.sourceImpact(id, source.id)); setImpact(r?.claims ?? []); };
  return <li className="source" data-state={source.state}>
    <div className="source-head">
      <div>
        {link ? <a href={link} target={link.startsWith("/api/") ? "_blank" : undefined} rel="noreferrer" className="source-label">{source.label}</a> : <span className="source-label">{source.label}</span>}
        <span className="row-sub"><span>{SOURCE_KIND_LABELS[source.kind]}</span>{source.checkedAt && <span className="row-sep">Checked {shortDate(source.checkedAt)}</span>}</span>
      </div>
      <StatusMark spec={COVERAGE_STATE[source.state]}>{COVERAGE_LABELS[source.state]}</StatusMark>
    </div>
    {source.stateDetail && <Text size="sm" c="dimmed">{source.stateDetail}</Text>}
    <Group gap="xs" align="flex-end" wrap="wrap">
      <NativeSelect size="sm" label="Use it as" value={role} onChange={e => setRole(e.currentTarget.value as SourceRole)} data={options(ROLE_LABELS, SOURCE_ROLES)} />
      <TextInput size="sm" className="grow" label="Your note" placeholder="e.g. old importer, comparison only" value={note} onChange={e => setNote(e.currentTarget.value)} maxLength={300} />
      {dirty && <Button size="sm" loading={busy} onClick={() => void run(() => channelsApi.patchSource(id, source.id, { role, roleNote: note.trim() || null })).then(onDetail)}>Save</Button>}
    </Group>
    <Group gap={4}>
      {canRetry(source) && <Button size="xs" variant="subtle" color="dark" leftSection={<RefreshCw size={14} aria-hidden="true" />} disabled={busy} onClick={() => void run(() => channelsApi.patchSource(id, source.id, { retry: true })).then(onDetail)}>Retry</Button>}
      {others.length > 0 && <Button size="xs" variant="subtle" color="dark" leftSection={<ArrowRightLeft size={14} aria-hidden="true" />} disabled={busy} onClick={() => setMoving(true)}>Move to another channel</Button>}
      <Button size="xs" variant="subtle" color="red" leftSection={<Trash2 size={14} aria-hidden="true" />} disabled={busy} onClick={() => void openRemove()}>Remove</Button>
    </Group>
    {error && <Alert color="red" role="alert">{error}</Alert>}
    <Modal opened={removing} onClose={() => setRemoving(false)} title={`Remove ${source.label}?`} centered>
      <Stack gap="sm">
        {!impact ? <DaveLoading line="Checking what depends on it…" rows={2} /> : impact.length ? <>
          <Text size="sm">What DAVE would stop relying on:</Text>
          <ul className="effect-list">{impact.map(c => <li key={c.text}>{c.text}</li>)}</ul>
        </> : <Text size="sm">Nothing DAVE currently believes depends on it.</Text>}
        <Text size="xs" c="dimmed">It stays listed as removed and never silently returns as evidence.</Text>
        <Group justify="flex-end"><Button variant="default" onClick={() => setRemoving(false)}>Keep it</Button>
          <Button color="red" loading={busy} disabled={!impact} onClick={() => void run(() => channelsApi.removeSource(id, source.id)).then(d => { onDetail(d); setRemoving(false); })}>Remove</Button></Group>
      </Stack>
    </Modal>
    <Modal opened={moving} onClose={() => setMoving(false)} title={`Move ${source.label}`} centered>
      <Stack gap="sm">
        <Text size="sm">The association moves. Private notes, commercials and conclusions from this channel stay here.</Text>
        <NativeSelect label="Move to" value={target} onChange={e => setTarget(e.currentTarget.value)} data={[{ value: "", label: "Choose a channel" }, ...others.map(c => ({ value: c.channel.id, label: c.channel.name }))]} />
        <Group justify="flex-end"><Button variant="default" onClick={() => setMoving(false)}>Cancel</Button>
          <Button loading={busy} disabled={!target} onClick={() => void run(() => channelsApi.moveSource(id, source.id, target)).then(d => { onDetail(d); setMoving(false); })}>Move</Button></Group>
      </Stack>
    </Modal>
  </li>;
}

/** Choose from what DAVE can find. Nothing is enrolled until the owner adds it. */
function Picker({ detail, onDetail, onDone }: { detail: ChannelDetail; onDetail: (d: ChannelDetail | null) => void; onDone: () => void }) {
  const id = detail.channel.id;
  const [q, setQ] = useState("");
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [picks, setPicks] = useState<Pick_[]>([]);
  const [loadError, setLoadError] = useState("");
  const [uploading, setUploading] = useState(false);
  const file = useRef<HTMLInputElement | null>(null);
  const { busy, error, setError, run } = useAction();
  const selected = useMemo(() => new Set(activeSources(detail.sources).map(s => pickKey(s))), [detail.sources]);
  useEffect(() => {
    const ac = new AbortController();
    const timer = window.setTimeout(() => {
      channelsApi.catalog(q.trim(), ac.signal).then(c => { setCatalog(c); setLoadError(""); }, e => { if (!ac.signal.aborted) setLoadError(errorText(e)); });
    }, q ? 250 : 0);
    return () => { ac.abort(); window.clearTimeout(timer); };
  }, [q]);
  const picked = (kind: Pick_["kind"], ref: string) => picks.some(p => pickKey(p) === pickKey({ kind, ref }));
  const box = (kind: Pick_["kind"], ref: string, label: string, sub: string) => {
    const already = selected.has(pickKey({ kind, ref }));
    return <li key={`${kind}:${ref}`}><Checkbox checked={already || picked(kind, ref)} disabled={already} onChange={() => setPicks(p => togglePick(p, { kind, ref, label }))}
      label={<span>{label}<span className="why-detail">{already ? "Already in this channel" : sub}</span></span>} /></li>;
  };
  const uploadFiles = async (files: FileList | null) => {
    if (!files?.length) return;
    setUploading(true); setError("");
    try { for (const f of [...files]) { const doc = await channelsApi.upload(f); setPicks(p => [...p, { kind: "document", ref: doc.id, label: doc.name, role: "primary", roleNote: "" }]); } }
    catch (e) { setError(errorText(e)); }
    finally { setUploading(false); if (file.current) file.current.value = ""; }
  };
  const add = async () => {
    const d = await run(() => channelsApi.addSources(id, picksToInput(picks)));
    if (d) { onDetail(d); setPicks([]); onDone(); }
  };
  const shared = (ids: string[]) => ids.filter(x => x !== id).length ? ` · also in ${ids.filter(x => x !== id).length} other channel${ids.filter(x => x !== id).length === 1 ? "" : "s"}` : "";
  return <Section id="src-add" title="Add sources" note="Discovery only helps you choose. One codebase can serve several channels; nothing private is shared between them."
    actions={<Button variant="subtle" color="dark" onClick={onDone}>Close</Button>}>
    <Stack gap="sm">
      <Group gap="xs" align="flex-end">
        <TextInput className="grow" label="Find projects, documents and meetings" leftSection={<Search size={16} aria-hidden="true" />} value={q} onChange={e => setQ(e.currentTarget.value)} />
        <Button variant="default" leftSection={<Upload size={16} aria-hidden="true" />} loading={uploading} onClick={() => file.current?.click()}>Upload documents</Button>
        <input ref={file} type="file" multiple hidden aria-label="Choose documents" accept=".pdf,.docx,.txt,.md,.csv,.html,.rtf,image/*" onChange={e => void uploadFiles(e.currentTarget.files)} />
      </Group>
      {loadError && <Alert color="red" role="alert">{loadError}</Alert>}
      {!catalog && !loadError && <DaveLoading line="Looking through what DAVE can see…" rows={2} />}
      {catalog && <Tabs defaultValue="projects" keepMounted={false}>
        <Tabs.List>
          <Tabs.Tab value="projects" leftSection={<FolderGit2 size={14} aria-hidden="true" />}>Code projects ({catalog.projects.length})</Tabs.Tab>
          <Tabs.Tab value="documents">Documents ({catalog.documents.length})</Tabs.Tab>
          <Tabs.Tab value="meetings">Meetings ({catalog.meetings.length})</Tabs.Tab>
          <Tabs.Tab value="series">Meeting series ({catalog.series.length})</Tabs.Tab>
        </Tabs.List>
        <Tabs.Panel value="projects"><ul className="catalog-list">{catalog.projects.map(p => box("project", p.id, p.name, `${p.path}${p.exists ? "" : " · folder not found"}${shared(p.channelIds)}`))}{!catalog.projects.length && <li className="why-detail">No projects match.</li>}</ul></Tabs.Panel>
        <Tabs.Panel value="documents"><ul className="catalog-list">{catalog.documents.map(d => box("document", d.id, d.name, `${d.kind} · ${d.textState} · ${shortDate(d.createdAt)}${shared(d.channelIds)}`))}{!catalog.documents.length && <li className="why-detail">No documents match. Upload one above.</li>}</ul></Tabs.Panel>
        <Tabs.Panel value="meetings"><ul className="catalog-list">{catalog.meetings.map(m => box("meeting", m.recordingId, m.title, `${shortDate(m.at)}${shared(m.channelIds)}`))}{!catalog.meetings.length && <li className="why-detail">No meetings match.</li>}</ul></Tabs.Panel>
        <Tabs.Panel value="series"><ul className="catalog-list">{catalog.series.map(s => box("meeting_series", s.key, s.label, `${s.count} meeting${s.count === 1 ? "" : "s"}, plus future ones in this series`))}{!catalog.series.length && <li className="why-detail">No recurring meetings found.</li>}</ul></Tabs.Panel>
      </Tabs>}
      {picks.length > 0 && <div className="picks">
        <Text fw={600} size="sm">Adding {picks.length}: say how each should be used</Text>
        <ul className="source-list">{picks.map((p, i) => <li key={pickKey(p)} className="source">
          <span className="source-label">{p.label}<span className="why-detail">{SOURCE_KIND_LABELS[p.kind]}</span></span>
          <Group gap="xs" align="flex-end" wrap="wrap">
            <NativeSelect size="sm" aria-label={`Role for ${p.label}`} value={p.role} onChange={e => { const role = e.currentTarget.value as SourceRole; setPicks(ps => ps.map((x, j) => j === i ? { ...x, role } : x)); }} data={options(ROLE_LABELS, SOURCE_ROLES)} />
            <TextInput size="sm" className="grow" aria-label={`Note for ${p.label}`} placeholder="Optional note, e.g. prototype only" value={p.roleNote} onChange={e => { const roleNote = e.currentTarget.value; setPicks(ps => ps.map((x, j) => j === i ? { ...x, roleNote } : x)); }} />
            <Button size="sm" variant="subtle" color="dark" onClick={() => setPicks(ps => ps.filter((_, j) => j !== i))}>Remove</Button>
          </Group>
        </li>)}</ul>
        <Group><Button loading={busy} onClick={() => void add()}>Add {picks.length} source{picks.length === 1 ? "" : "s"}</Button></Group>
      </div>}
      {error && <Alert color="red" role="alert">{error}</Alert>}
    </Stack>
  </Section>;
}

/** Bring forward an old account: an opt-in preview, shown only when there is something. Nothing is pre-ticked. */
function Legacy({ channelId, onDetail }: { channelId: string; onDetail: (d: ChannelDetail | null) => void }) {
  const [preview, setPreview] = useState<LegacyPreview | null>(null);
  const [keys, setKeys] = useState<string[]>([]);
  const [done, setDone] = useState("");
  const { busy, error, run } = useAction();
  useEffect(() => {
    const ac = new AbortController();
    channelsApi.legacy(channelId, ac.signal).then(setPreview, () => setPreview(null));
    return () => ac.abort();
  }, [channelId]);
  if (!preview?.candidates.length && !done) return null;
  const bring = async () => {
    const d = await run(() => channelsApi.importLegacy(channelId, keys));
    if (d) { onDetail(d); setDone(`Brought forward ${keys.length}.`); setPreview(p => p ? { ...p, candidates: p.candidates.filter(c => !keys.includes(c.key)) } : p); setKeys([]); }
  };
  return <details className="app-panel panel-disclosure legacy">
    <summary><RotateCcw size={16} aria-hidden="true" /> Bring forward old records (optional)</summary>
    <div className="panel-disclosure-body"><Stack gap="sm">
      <Text size="sm" c="dimmed">{preview?.note || "Notes and decisions from DAVE's earlier screens that look related. Tick only what still matters; the rest stays in the Library."}</Text>
      {done && <Text size="sm" role="status">{done}</Text>}
      <ul className="catalog-list">{preview?.candidates.map(c => <li key={c.key}><Checkbox checked={keys.includes(c.key)} onChange={e => { const on = e.currentTarget.checked; setKeys(k => on ? [...k, c.key] : k.filter(x => x !== c.key)); }}
        label={<span>{c.text}<span className="why-detail">Becomes: {c.becomes}{c.projectName ? ` · ${c.projectName}` : ""}{c.at ? ` · ${shortDate(c.at)}` : ""}</span></span>} /></li>)}</ul>
      {error && <Alert color="red" role="alert">{error}</Alert>}
      <Group><Button variant="default" disabled={!keys.length} loading={busy} onClick={() => void bring()}>Bring forward {keys.length || ""}</Button></Group>
    </Stack></div>
  </details>;
}

/** Recent changes, newest first, each undoable once. */
export function Changes({ detail, onDetail }: { detail: ChannelDetail; onDetail: (d: ChannelDetail | null) => void }) {
  const { busy, error, run } = useAction();
  const changes = [...detail.changes].sort((a, b) => b.at.localeCompare(a.at)).slice(0, 30);
  return <details className="app-panel panel-disclosure">
    <summary>Recent changes ({detail.changes.length})</summary>
    <div className="panel-disclosure-body">
      {!changes.length ? <Text size="sm" c="dimmed">No changes yet.</Text> : <ul className="change-list">{changes.map(c => <li key={c.id} data-undone={!!c.undoneAt || undefined}>
        <span>{c.summary}</span><span className="why-detail">{shortDate(c.at)}{c.undoneAt ? " · undone" : ""}</span>
        {c.undoable && !c.undoneAt && <Button size="xs" variant="subtle" color="dark" leftSection={<Undo2 size={14} aria-hidden="true" />} disabled={busy} onClick={() => void run(() => channelsApi.undo(detail.channel.id, c.id)).then(onDetail)}>Undo</Button>}
      </li>)}</ul>}
      {error && <Alert color="red" role="alert">{error}</Alert>}
    </div>
  </details>;
}
