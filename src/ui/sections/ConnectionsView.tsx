import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { Alert, Button, Card, Group, Modal, NativeSelect, Stack, Switch, Text, Title } from "@mantine/core";
import { ModelSelect } from "../components/ModelSelect.tsx";
import { MODEL_LABEL, OPENAI_MODELS } from "../../providers/models.ts";
import type { ProviderService } from "../../providers/index.ts";
import { deliveryApi } from "../delivery-api.ts";
import { workApi } from "../work-api.ts";
import type { WorkSettingsView } from "../../work/types.ts";
import { parseRoute } from "../navigation.ts";
import { PageHeader } from "../components/WorkspacePrimitives.tsx";
import { ArrowLeft, ArrowRight, Ban, CircleX, GitMerge, LoaderCircle, Plug, RefreshCw, RotateCcw, Unplug, X } from "lucide-react";
import { StatusIcon, StatusMark, StatusTile } from "../components/Status.tsx";
import type { StatusSpec } from "../status.ts";
import { DaveLoading } from "../atmosphere/DaveStates.tsx";

/** OpenAI connection states from the provider service, as marks. */
const PROVIDER_STATE = {
  connected: { tone: "green", icon: Plug, label: "Connected" },
  connecting: { tone: "blue", icon: LoaderCircle, label: "Connecting", spin: true },
  disconnected: { tone: "gray", icon: Unplug, label: "Not connected" },
  reconnect_required: { tone: "amber", icon: CircleX, label: "Reconnect needed" },
} as const satisfies Readonly<Record<string, StatusSpec>>;
const providerMark = (state: string | undefined): StatusSpec => state && state in PROVIDER_STATE ? PROVIDER_STATE[state as keyof typeof PROVIDER_STATE] : PROVIDER_STATE.disconnected;
// Meeting code loads only when Connections or Meetings is opened.
const FathomConnection = lazy(() => import("./FathomConnection.tsx").then(m => ({ default: m.FathomConnection })));
const PhonePairing = lazy(() => import("./PhonePairing.tsx").then(m => ({ default: m.PhonePairing })));

type Status = ReturnType<ProviderService["status"]>;

/** Opt-in: read-only `gh pr list` for merged pull requests. Off until you switch it on. */
function GithubSwitch() {
  const [view, setView] = useState<WorkSettingsView | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => { const ac = new AbortController(); workApi.settings(ac.signal).then(v => { if (!ac.signal.aborted) setView(v); }).catch((e: unknown) => { if (!ac.signal.aborted) setError(e instanceof Error ? e.message : "Settings unavailable. Retry."); }); return () => ac.abort(); }, []);
  const toggle = async (github: boolean) => {
    setBusy(true); setError("");
    try { setView(await workApi.setGithub(github)); } catch (e) { setError(e instanceof Error ? e.message : "Could not save. Retry."); } finally { setBusy(false); }
  };
  const health = view?.sources.find(s => s.source === "github");
  return <Card withBorder radius="md" padding="md" className="connection-card" data-tone={view?.githubEnabled ? "green" : "gray"}><Stack gap="sm">
    <Title order={3} className="connection-title"><StatusTile spec={{ tone: view?.githubEnabled ? "green" : "gray", icon: GitMerge, label: "" }} size={18} />GitHub</Title>
    <Switch label="Check GitHub for merged pull requests (uses your gh sign-in)" checked={view?.githubEnabled ?? false} disabled={busy || !view} onChange={e => void toggle(e.currentTarget.checked)} />
    <Text size="xs" c="dimmed">Every 10 minutes DAVE asks gh for recently merged pull requests in projects hosted on GitHub. It keeps only titles and a short summary, and never changes anything on GitHub.</Text>
    {view?.githubEnabled && health?.state === "degraded" && <Text size="sm" c="orange">GitHub check needs attention: {health.detail}</Text>}
    {error && <Alert color="red" role="alert">{error}</Alert>}
  </Stack></Card>;
}
export function ConnectionsView() {
  const [status, setStatus] = useState<Status | null>(null);
  const [storage, setStorage] = useState("keychain");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  const lock = useRef(false);
  const returnTo = parseRoute(location.hash).returnTo;
  const load = async (signal?: AbortSignal) => { try { const value = await deliveryApi<Status>("/api/providers", undefined, signal); if (!signal?.aborted) { setStatus(value); setError(""); } } catch (e) { if (!signal?.aborted) setError(e instanceof Error ? e.message : "Status unavailable. Retry."); } };
  useEffect(() => { const ac = new AbortController(); void load(ac.signal); return () => ac.abort(); }, []);
  useEffect(() => {
    if (status?.operation?.status !== "pending") return;
    const ac = new AbortController(); let timer: ReturnType<typeof setTimeout>;
    const poll = async () => { if (document.visibilityState === "visible") await load(ac.signal); if (!ac.signal.aborted) timer = setTimeout(poll, 2000); };
    timer = setTimeout(poll, 2000);
    return () => { ac.abort(); clearTimeout(timer); };
  }, [status?.operation?.status]);
  const action = async (name: string) => {
    if (lock.current) return;
    lock.current = true; setBusy(true); setError("");
    try { await deliveryApi(`/api/providers/openai/${name}`, name === "connect" || name === "restore" ? { storage } : name === "cancel" ? { operationId: status?.operation?.id } : {}); await load(); }
    catch (e) { setError(e instanceof Error ? e.message : "Connection action failed. Retry."); }
    finally { setBusy(false); lock.current = false; }
  };
  const pending = status?.operation?.status === "pending";
  return <Stack gap="md">
    <PageHeader title="Connections" actions={<Group gap="xs">{returnTo && <Button component="a" href={returnTo} variant="default" leftSection={<ArrowLeft size={16} aria-hidden="true" />}>Return to setup</Button>}<Button variant="subtle" color="dark" leftSection={<RefreshCw size={16} aria-hidden="true" />} disabled={busy} onClick={() => void load()}>Reload connection status</Button></Group>} />
    <nav aria-label="Connection sections" className="connections-directory">
      {[['model','OpenAI','Planning and analysis'],['meetings','Fathom','Meeting import'],['work','GitHub','Merged work'],['mobile','Phone','Pair a device'],['other','Claude','Availability']].map(([id,name,purpose])=>
        <button type="button" key={id} onClick={()=>{const el=document.getElementById(`service-${id}`);el?.focus({preventScroll:true});el?.scrollIntoView({block:'start'});}}><strong>{name}</strong><span>{purpose}</span></button>)}
    </nav>
    {status && <div className="count-strip" role="group" aria-label="Connection summary">
      <StatusMark spec={providerMark(status.openai.state)}>OpenAI: {providerMark(status.openai.state).label}</StatusMark>
      <StatusMark spec={{ tone: "gray", icon: Ban, label: "" }}>Claude unavailable</StatusMark>
    </div>}
    <Text size="sm" c="dimmed">Planning sends only your explicitly previewed and approved project packet to the selected provider. Subscription and model access depend on your account. Dave never switches model, provider or billing method silently.</Text>
    {error && <Alert color="red" title="Connection action needs attention" role="alert">{error}</Alert>}
    {!status && <Text role="status">Connection status not loaded.</Text>}
    <section id="service-model" tabIndex={-1}><Card withBorder radius="md" padding="md" className="connection-card" data-tone={status ? providerMark(status.openai.state).tone : undefined}><Stack gap="sm">
      <Title order={3} className="connection-title"><StatusTile spec={status ? providerMark(status.openai.state) : PROVIDER_STATE.connecting} size={18} />OpenAI</Title>
      <Text role="status" fw={600}>Status: {status?.openai.state ?? "loading"}{status?.operation ? `, Sign-in ${status.operation.status}` : ""}</Text>
      <Text size="sm" c="dimmed">Available models: {OPENAI_MODELS.map(id => MODEL_LABEL[id]).join(", ")}. Listing does not establish account entitlement.</Text>
      <Group grow align="flex-start"><ModelSelect feature="ask" label="Ask meetings" /><ModelSelect feature="meetings" label="Meeting analysis and follow-ups" /></Group>
      <Text size="xs" c="dimmed">Delivery planning picks its model per project.</Text>
      {status && status.openai.state !== "connected" && !pending && <><NativeSelect label="Credential storage for connect or restore" value={storage} onChange={e => setStorage(e.currentTarget.value)} disabled={busy || pending} data={[{ value: "keychain", label: "macOS Keychain: Dave-owned persistent connection" }, { value: "session", label: "Session only: lost when Dave stops" }]} />
      <Text size="xs" c="dimmed">Keychain never silently falls back to session storage. Restore explicitly reads the selected store. Disconnect removes Dave's selected stored connection.</Text></>}
      {(status?.openai.error || status?.operation?.error) && <Alert color="red" title="OpenAI connection needs attention">{status.operation?.message ?? status.operation?.error ?? status.openai.error} Retry sign-in for expired credentials; free the callback port without stopping another app, or explicitly choose session storage if Keychain is unavailable.</Alert>}
      <Group gap="xs">{status && status.openai.state !== "connected" && !pending && <><Button leftSection={<Plug size={16} aria-hidden="true" />} disabled={busy} onClick={() => void action("connect")}>Connect OpenAI</Button><Button variant="default" leftSection={<RotateCcw size={16} aria-hidden="true" />} disabled={busy} onClick={() => void action("restore")}>Restore connection</Button></>}{pending && <Button variant="default" leftSection={<X size={16} aria-hidden="true" />} disabled={busy} onClick={() => void action("cancel")}>Cancel sign-in</Button>}{status && !pending && status.openai.state!=="disconnected" && <Button variant="subtle" color="red" leftSection={<Unplug size={16} aria-hidden="true" />} disabled={busy} onClick={() => setConfirmDisconnect(true)}>Disconnect OpenAI</Button>}</Group>
      {pending && <Text size="sm" className="status-line"><StatusIcon spec={PROVIDER_STATE.connecting} />Waiting for your browser sign-in. You can cancel; Dave does not claim connection until sign-in succeeds.</Text>}
    </Stack></Card>
    </section>
    <section id="service-meetings" tabIndex={-1}><Suspense fallback={<DaveLoading line="Dialling Fathom…" rows={2} />}><FathomConnection /></Suspense>
    </section>
    <section id="service-work" tabIndex={-1}><GithubSwitch /></section>
    <section id="service-mobile" tabIndex={-1}>
    <Suspense fallback={<DaveLoading line="Finding your phone settings…" rows={2} />}><PhonePairing /></Suspense>
    </section>
    <section id="service-other" tabIndex={-1}><Card withBorder radius="md" padding="md" className="connection-card" data-tone="gray"><Stack gap="sm"><Title order={3} className="connection-title"><StatusTile spec={{ tone: "gray", icon: Ban, label: "" }} size={18} />Anthropic / Claude subscription</Title><Text fw={600}>Status: {status?.claude.state ?? "loading"}</Text><Text size="sm" c="dimmed">Requested models: claude-fable-5-1, claude-opus-5.</Text><Text size="sm">{status?.claude.error ?? "Claude remains unavailable until verified official-runtime isolation is supported."}</Text><Text size="xs" c="dimmed">No Claude login or inference is started here. No Anthropic API-key fallback. Credentials and subscription billing remain owned by the official Claude application.</Text></Stack></Card>
    </section>
    {!returnTo && <Button component="a" href="#projects" variant="subtle" color="dark" rightSection={<ArrowRight size={16} aria-hidden="true" />} className="inline-link-button">Choose project goal and planning model</Button>}
    <Modal opened={confirmDisconnect} onClose={() => setConfirmDisconnect(false)} title="Disconnect OpenAI?" centered>
      <Stack><Text>This removes DAVE's selected stored connection. Planning will need a new connection; saved plans and evidence remain. It does not cancel your provider subscription.</Text><Group><Button variant="default" onClick={() => setConfirmDisconnect(false)}>Keep connection</Button><Button color="red" disabled={busy} onClick={() => { setConfirmDisconnect(false); void action("disconnect"); }}>Confirm disconnect</Button></Group></Stack>
    </Modal>
  </Stack>;
}
