import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { Alert, Button, Group, Menu, Modal, SegmentedControl, Stack, Text, Textarea, TextInput } from "@mantine/core";
import { Archive, ArchiveRestore, ChevronDown, MessageCircleQuestion, Pause, Pencil, Pin, PinOff, Play } from "lucide-react";
import type { AskResponse, ChannelDetail, ChannelKind } from "../../../channels/types.ts";
import { channelsApi, ChannelRequestError } from "../../channels-api.ts";
import { portfolioChanged } from "../../channels-store.tsx";
import { channelLink, CHANNEL_VIEWS, homeLink, type ChannelView as View } from "../../navigation.ts";
import { STAGE_LABELS } from "../../channels-model.ts";
import { DaveLoading, DaveOops } from "../../atmosphere/DaveStates.tsx";
import { EmptyState } from "../../components/WorkspacePrimitives.tsx";
import { PauseModal } from "../home/PauseModal.tsx";
import { TellDave } from "./TellDave.tsx";
import { errorText } from "./parts.tsx";
import { Overview, ClientView } from "./Overview.tsx";

const Acceptance = lazy(() => import("./Acceptance.tsx").then(m => ({ default: m.Acceptance })));
const Commercials = lazy(() => import("./Commercials.tsx").then(m => ({ default: m.Commercials })));
const Work = lazy(() => import("./Work.tsx").then(m => ({ default: m.Work })));
const Sources = lazy(() => import("./Sources.tsx").then(m => ({ default: m.Sources })));

const VIEW_LABELS: Record<View, string> = { overview: "Overview", acceptance: "Acceptance", client: "Client", commercials: "Commercials", work: "Work", sources: "Sources" };

/** One engagement: what DAVE understands, how to tell it more, and six ways to look closer. */
export function ChannelView({ channelId, view, setup }: { channelId: string; view: View; setup: boolean }) {
  const [detail, setDetail] = useState<ChannelDetail | null>(null);
  const [missing, setMissing] = useState(false);
  const [error, setError] = useState("");
  const [editing, setEditing] = useState(false);
  const [pausing, setPausing] = useState(false);
  const viewed = useRef(false);
  const load = useCallback(async (signal?: AbortSignal) => {
    try {
      const next = await channelsApi.get(channelId, signal);
      if (signal?.aborted) return;
      setDetail(next); setError(""); setMissing(false);
      // Opening the channel marks it viewed; "what changed since you last looked" was measured before this.
      if (!viewed.current) { viewed.current = true; void channelsApi.viewed(channelId).then(portfolioChanged, () => undefined); }
    } catch (e) {
      if (signal?.aborted) return;
      if (e instanceof ChannelRequestError && e.status === 404) setMissing(true); else setError(errorText(e));
    }
  }, [channelId]);
  useEffect(() => { const ac = new AbortController(); void load(ac.signal); return () => ac.abort(); }, [load]);
  const update = useCallback((next: ChannelDetail) => setDetail(next), []);

  if (missing) return <EmptyState mood="oops" title="This channel is not in DAVE" action={<Button component="a" href={homeLink()}>Open your portfolio</Button>}>It may have been removed, or the link is out of date.</EmptyState>;
  if (!detail) return error ? <DaveOops title="The channel did not load">{error} <Button size="xs" variant="default" onClick={() => void load()}>Try again</Button></DaveOops> : <DaveLoading line="Opening the channel…" rows={4} />;

  const c = detail.channel;
  const patch = async (p: Parameters<typeof channelsApi.patch>[1]) => {
    try { setDetail(await channelsApi.patch(c.id, p)); portfolioChanged(); } catch (e) { setError(errorText(e)); }
  };
  const phase = detail.understanding.phases.find(p => p.phase.status === "active") ?? detail.understanding.phases[0] ?? null;
  return <Stack gap="md" className="channel">
    <header className="channel-head">
      <div className="channel-head-text">
        <h1 tabIndex={-1}>{c.name}</h1>
        <div className="row-sub">
          {c.client && <span>{c.client}</span>}
          <span className={c.client ? "row-sep" : undefined}>{c.kind === "client" ? "Client engagement" : "Internal product"}</span>
          {phase && <span className="row-sep">{phase.phase.name} · {STAGE_LABELS[phase.phase.stage]}</span>}
          {c.state !== "active" && <span className="row-sep portfolio-tag">{c.state === "paused" ? "Paused" : "Archived"}</span>}
          {c.group && <span className="row-sep">{c.group}</span>}
        </div>
      </div>
      <Group gap="xs">
        <Button variant="default" leftSection={<Pencil size={16} aria-hidden="true" />} onClick={() => setEditing(true)}>Edit</Button>
        <Menu position="bottom-end">
          <Menu.Target><Button variant="default" rightSection={<ChevronDown size={16} aria-hidden="true" />}>Channel</Button></Menu.Target>
          <Menu.Dropdown>
            <Menu.Item leftSection={c.pinned ? <PinOff size={14} /> : <Pin size={14} />} onClick={() => void patch({ pinned: !c.pinned })}>{c.pinned ? "Unpin" : "Pin to top"}</Menu.Item>
            {c.state === "active" && <Menu.Item leftSection={<Pause size={14} />} onClick={() => setPausing(true)}>Pause…</Menu.Item>}
            {c.state !== "active" && <Menu.Item leftSection={c.state === "archived" ? <ArchiveRestore size={14} /> : <Play size={14} />} onClick={() => void patch({ state: "active" })}>{c.state === "archived" ? "Restore" : "Resume"}</Menu.Item>}
            {c.state !== "archived" && <Menu.Item leftSection={<Archive size={14} />} onClick={() => void patch({ state: "archived" })}>Archive</Menu.Item>}
          </Menu.Dropdown>
        </Menu>
      </Group>
    </header>
    {error && <Alert color="red" role="alert" withCloseButton onClose={() => setError("")}>{error}</Alert>}
    <section className="app-panel tell-panel" aria-label="Tell DAVE"><div className="panel-body"><TellDave channelId={c.id} onDetail={update} /></div></section>
    <AskLine channelId={c.id} />
    <nav className="workspace-filter channel-views" aria-label="Channel views">{CHANNEL_VIEWS.map(v => <a key={v} href={channelLink(c.id, v)} aria-current={view === v ? "true" : undefined}>{VIEW_LABELS[v]}</a>)}</nav>
    <Suspense fallback={<DaveLoading line="Gathering that view…" />}>
      {view === "overview" && <Overview detail={detail} />}
      {view === "acceptance" && <Acceptance detail={detail} onDetail={update} />}
      {view === "client" && <ClientView detail={detail} onDetail={update} />}
      {view === "commercials" && <Commercials channelId={c.id} detail={detail} />}
      {view === "work" && <Work detail={detail} onDetail={update} />}
      {view === "sources" && <Sources detail={detail} onDetail={update} setup={setup} />}
    </Suspense>
    <EditModal opened={editing} detail={detail} onClose={() => setEditing(false)} onSaved={d => { setDetail(d); portfolioChanged(); }} />
    <PauseModal channel={pausing ? { id: c.id, name: c.name } : null} onClose={() => { setPausing(false); void load(); }} />
  </Stack>;
}

/** Questions never write. Short answer first; the evidence on request. */
function AskLine({ channelId }: { channelId: string }) {
  const [q, setQ] = useState("");
  const [answer, setAnswer] = useState<AskResponse | null>(null);
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  const ask = async (question: string) => {
    if (!question.trim()) return;
    setBusy(true); setError(""); setQ(question);
    try { setAnswer(await channelsApi.ask(channelId, question.trim())); }
    catch (e) { setError(errorText(e)); }
    finally { setBusy(false); }
  };
  return <section className="ask-line" aria-label="Ask about this channel">
    <form onSubmit={e => { e.preventDefault(); void ask(q); }}>
      <Group gap="xs" align="flex-end" wrap="wrap">
        <TextInput className="grow" label="Ask" placeholder="Are we building what they hired us for?" value={q} onChange={e => setQ(e.currentTarget.value)} leftSection={<MessageCircleQuestion size={16} aria-hidden="true" />} />
        <Button type="submit" variant="default" loading={busy} disabled={!q.trim()}>Ask</Button>
        <Button variant="subtle" color="dark" disabled={busy} onClick={() => void ask("Catch me up in 20 seconds.")}>Catch me up in 20 seconds</Button>
        {answer && <Button variant="subtle" color="dark" disabled={busy} onClick={() => void ask("Why do you think that? Show me the evidence.")}>Why?</Button>}
      </Group>
    </form>
    {error && <Alert color="red" role="alert" mt="xs">{error}</Alert>}
    {answer && <div className="ask-answer" role="status">
      <Text className="effect-reply">{answer.short}</Text>
      {!answer.interpreted && <Text size="xs" c="dimmed">Assembled from what the channel records; DAVE's model was unavailable.</Text>}
      {(answer.detail || answer.refs.length > 0 || answer.uncertainties.length > 0) && <details className="quiet-details"><summary>Show the detail</summary>
        <Stack gap={6}>
          {answer.detail && <Text size="sm" style={{ whiteSpace: "pre-wrap" }}>{answer.detail}</Text>}
          {answer.uncertainties.length > 0 && <><Text size="sm" fw={600}>Still uncertain</Text><ul className="effect-list">{answer.uncertainties.map(u => <li key={u}>{u}</li>)}</ul></>}
          {answer.refs.length > 0 && <><Text size="sm" fw={600}>Based on</Text><ul className="why-list">{answer.refs.map((r, i) => <li key={i}>{r.link ? <a href={r.link}>{r.label}</a> : <strong>{r.label}</strong>}{r.locator && <span className="why-detail">{r.locator}</span>}</li>)}</ul></>}
        </Stack>
      </details>}
    </div>}
  </section>;
}

function EditModal({ opened, detail, onClose, onSaved }: { opened: boolean; detail: ChannelDetail; onClose: () => void; onSaved: (d: ChannelDetail) => void }) {
  const c = detail.channel;
  const [name, setName] = useState(c.name), [client, setClient] = useState(c.client ?? ""), [kind, setKind] = useState<ChannelKind>(c.kind);
  const [purpose, setPurpose] = useState(c.purpose ?? ""), [group, setGroup] = useState(c.group ?? "");
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  useEffect(() => { if (opened) { setName(c.name); setClient(c.client ?? ""); setKind(c.kind); setPurpose(c.purpose ?? ""); setGroup(c.group ?? ""); setError(""); } }, [opened, c]);
  const save = async () => {
    setBusy(true); setError("");
    try { onSaved(await channelsApi.patch(c.id, { name: name.trim(), client: client.trim() || null, kind, purpose: purpose.trim() || null, group: group.trim() || null })); onClose(); }
    catch (e) { setError(errorText(e)); }
    finally { setBusy(false); }
  };
  return <Modal opened={opened} onClose={onClose} title="Edit channel" centered size="lg">
    <form onSubmit={e => { e.preventDefault(); void save(); }}><Stack gap="sm">
      <TextInput label="Name" required value={name} onChange={e => setName(e.currentTarget.value)} maxLength={120} />
      <div><Text size="sm" fw={500} mb={4}>Kind</Text><SegmentedControl value={kind} onChange={v => setKind(v as ChannelKind)} data={[{ value: "client", label: "Client engagement" }, { value: "internal", label: "Internal product" }]} /></div>
      <TextInput label="Client" value={client} onChange={e => setClient(e.currentTarget.value)} maxLength={120} />
      <Textarea label="What belongs here" autosize minRows={2} maxRows={8} value={purpose} onChange={e => setPurpose(e.currentTarget.value)} />
      <TextInput label="Group" value={group} onChange={e => setGroup(e.currentTarget.value)} maxLength={80} />
      {error && <Alert color="red" role="alert">{error}</Alert>}
      <Group justify="flex-end"><Button variant="default" onClick={onClose}>Cancel</Button><Button type="submit" loading={busy} disabled={!name.trim()}>Save</Button></Group>
    </Stack></form>
  </Modal>;
}
