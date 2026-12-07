import { useEffect, useRef, useState } from "react";
import { Alert, Button, Group, NativeSelect, Stack, Tabs, Text, Title } from "@mantine/core";
import { ArrowRight, Bot, ChevronLeft, CircleDashed, FileDiff, GitMerge, UserCheck } from "lucide-react";
import { ACTIVE, type AgentRun, type RunEvent, type PacketSummary, type ReviewPacket } from "../../agents/types.ts";
import { deliveryApi } from "../delivery-api.ts";
import { parseRoute, routeLink } from "../navigation.ts";
import { CountPill, StatusIcon, StatusMark, TrustLadder, type LadderStep } from "../components/Status.tsx";
import { CHECK_RESULT, RUN_STATUS, checkResult } from "../status.ts";
import { relative } from "../format.ts";

/** Plain words per status, derived from the one status language so they cannot drift. */
export const RUN_LABELS = Object.fromEntries(Object.entries(RUN_STATUS).map(([key, spec]) => [key, spec.label])) as Record<AgentRun["status"], string>;
const errorText = (error: unknown) => error instanceof Error ? error.message : "Request failed. Your draft is retained.";
/** Count beside a tab label. aria-hidden, so the tab's accessible name stays the plain word. */
const tabCount = (value: number) => value ? { rightSection: <CountPill value={value} /> } : {};

function EvidenceHistory({ id, history }: { id: string; history: PacketSummary[] }) {
  const [selected, setSelected] = useState(""), [packet, setPacket] = useState<ReviewPacket | null>(null), [error, setError] = useState("");
  useEffect(() => {
    setPacket(null); setError(""); if (!selected) return;
    const ac = new AbortController();
    void deliveryApi<ReviewPacket>(`/api/agents/runs/${id}/evidence/${selected}`, undefined, ac.signal).then(value => { if (!ac.signal.aborted) setPacket(value); }).catch(error => { if (!ac.signal.aborted) setError(errorText(error)); });
    return () => ac.abort();
  }, [id, selected]);
  if (!history.length) return null;
  return <details className="quiet-details"><summary>Retained evidence history ({history.length})</summary><Stack mt="sm" gap="sm">
    <Text size="sm" c="dimmed">Historical snapshots do not prove the current workspace still passes.</Text>
    <NativeSelect label="Previous review packet" value={selected} onChange={e => setSelected(e.currentTarget.value)} data={[{ value: "", label: "Choose a recorded snapshot" }, ...history.map(h => ({ value: String(h.id), label: `Turn ${h.turn}, ${new Date(h.createdAt).toLocaleString()}` }))]} />
    {error && <Alert color="red" role="alert">{error}</Alert>}
    {selected && !packet && !error && <Text role="status">Loading recorded evidence…</Text>}
    {packet && <>
      <ul className="result-list" aria-label="Snapshot checks">{packet.checks.length ? packet.checks.map((check, index) => { const spec = CHECK_RESULT[checkResult(check.exitCode)]; return <li key={index} className="result-row"><StatusIcon spec={spec} /><span className="result-row-title">{check.label}</span><span className="result-row-detail">{spec.label}{check.exitCode !== null ? ` · exit ${check.exitCode}` : ""}</span></li>; }) : <li className="result-row"><StatusIcon spec={CHECK_RESULT["not-run"]} /><span className="result-row-title">No checks in this snapshot</span></li>}</ul>
      <details className="quiet-details"><summary>Raw packet (JSON)</summary><pre className="agent-output" role="region" tabIndex={0} aria-label="Historical evidence">{JSON.stringify(packet, null, 2)}</pre></details>
    </>}
  </Stack></details>;
}

/** Reported, checked, accepted, shipped: four separate facts, never one green blob. */
function ladderFor(run: AgentRun): LadderStep[] {
  const configured = run.checks.length;
  const results = run.packet?.checks ?? [];
  const passing = results.filter(check => check.exitCode === 0).length;
  const failing = results.some(check => check.exitCode !== 0);
  const reported = !!run.packet || ["review", "checking", "accepted"].includes(run.status);
  const checks: LadderStep = !configured
    ? { spec: { tone: "gray", icon: CircleDashed, label: "" }, title: "No automated checks", detail: "Manual review only", state: "todo" }
    : failing ? { spec: CHECK_RESULT.failed, title: "Checks failed", detail: `${passing} of ${configured} passing`, state: "current" }
    : results.length === configured ? { spec: CHECK_RESULT.passed, title: "Checks passed", detail: `${passing} of ${configured} on this revision`, state: "done" }
    : { spec: CHECK_RESULT["not-run"], title: "Checks not run", detail: `${passing} of ${configured} on this revision`, state: run.status === "review" ? "current" : "todo" };
  const reviewing = run.status === "review";
  return [
    reported
      ? { spec: { tone: "gray", icon: Bot, label: "" }, title: "Agent finished", detail: "Reported, not verified", state: "done" }
      : ACTIVE.includes(run.status) || run.status === "queued"
        ? { spec: { tone: "blue", icon: Bot, label: "" }, title: "Agent working", detail: "Nothing to review yet", state: "current" }
        : { spec: { tone: "gray", icon: Bot, label: "" }, title: "Agent did not finish", detail: "No result to review", state: "todo" },
    checks,
    run.status === "accepted"
      ? { spec: { tone: "green", icon: UserCheck, label: "" }, title: "You accepted", detail: "Recorded decision", state: "done" }
      : { spec: { tone: reviewing ? "amber" : "gray", icon: UserCheck, label: "" }, title: "You accept", detail: reviewing ? "Waiting for you" : "Not yet", state: reviewing ? "current" : "todo" },
    { spec: { tone: "gray", icon: GitMerge, label: "" }, title: "Merge or deploy", detail: "Separate. Accepting does not do this", state: "separate" },
  ];
}

/** One run of the retired Agent desk, read-only: what was asked, what it did and what was decided. Nothing here acts. */
export function AgentRunWorkspace({ id, returnTo }: { id: string; returnTo: string | null }) {
  const [run, setRun] = useState<AgentRun | null>(null), [events, setEvents] = useState<RunEvent[]>([]);
  const [connectionError, setConnectionError] = useState(""), [history, setHistory] = useState<PacketSummary[]>([]);
  const heading = useRef<HTMLHeadingElement>(null);
  const runFilter = parseRoute(location.hash).runFilter;
  const listHref = routeLink("agents", { filter: runFilter === "all" ? null : runFilter, return: returnTo });
  const restoreListFocus = () => requestAnimationFrame(() => document.getElementById(`agent-row-${id}`)?.focus());
  useEffect(() => { heading.current?.focus(); }, [run?.id]);
  useEffect(() => {
    const ac = new AbortController();
    deliveryApi<{ run: AgentRun; events: RunEvent[]; history: PacketSummary[] }>(`/api/agents/runs/${id}?after=0`, undefined, ac.signal)
      .then(value => { if (!ac.signal.aborted) { setRun(value.run); setHistory(value.history); setEvents(value.events.slice(-500)); setConnectionError(""); } })
      .catch(error => { if (!ac.signal.aborted) setConnectionError(errorText(error)); });
    return () => ac.abort();
  }, [id]);
  const back = <Group gap="xs"><Button component="a" href={listHref} variant="subtle" color="dark" leftSection={<ChevronLeft size={16} aria-hidden="true" />} onClick={restoreListFocus}>All runs</Button>{returnTo && <Button component="a" href={returnTo} variant="subtle" color="dark">Return to inbox context</Button>}</Group>;
  if (!run) return <Stack>{back}{connectionError ? <Alert color="red" role="alert">{connectionError}</Alert> : <Text role="status">Loading run…</Text>}</Stack>;
  const spec = RUN_STATUS[run.status];
  return <Stack gap="md">
    {back}
    <header className="run-header">
      <Title order={3} ref={heading} tabIndex={-1}>{run.title}</Title>
      <div className="status-line"><span>{run.projectName}</span><StatusMark spec={spec} strong /><span>Updated {relative(run.updatedAt)}</span></div>
      {run.reason && <Text size="sm">{run.reason}</Text>}
    </header>
    <Text size="sm" c="dimmed">History from the retired Agent desk. It is read-only: DAVE no longer runs agents.</Text>
    <TrustLadder steps={ladderFor(run)} />
    {run.handoffId && <Group gap="xs"><Button component="a" href={`#queue?delivery=${encodeURIComponent(run.projectId)}`} variant="subtle" color="dark" rightSection={<ArrowRight size={16} aria-hidden="true" />}>Open linked delivery and milestone review</Button></Group>}
    <Tabs defaultValue="activity" keepMounted className="run-tabs">
      <Tabs.List aria-label="Run evidence"><Tabs.Tab value="activity">Activity</Tabs.Tab><Tabs.Tab value="changes" {...tabCount(run.packet?.files.length ?? 0)}>Changes</Tabs.Tab><Tabs.Tab value="checks" {...tabCount(run.checks.length)}>Checks</Tabs.Tab></Tabs.List>
      <Tabs.Panel value="activity" pt="md"><Text size="sm" c="dimmed" mb="xs">Latest recorded events; common credential patterns were redacted. Agent text is not verified evidence.</Text><pre className="agent-output" role="region" tabIndex={0} aria-label="Agent activity">{events.map(event => event.kind === "output" ? event.text : `\n[${event.kind}] ${event.text}\n`).join("") || "No activity recorded."}</pre></Tabs.Panel>
      <Tabs.Panel value="changes" pt="md">{run.packet ? <Stack gap="sm">
        <p className="section-label">Changed files · captured {relative(run.packet.capturedAt)}</p>
        <ul className="result-list" aria-label="Changed files">{run.packet.files.length ? run.packet.files.map(file => <li key={file} className="result-row"><StatusIcon spec={{ tone: "blue", icon: FileDiff, label: "" }} /><span className="result-row-title">{file}</span></li>) : <li className="result-row"><StatusIcon spec={CHECK_RESULT["not-run"]} /><span className="result-row-title">No file changes</span></li>}</ul>
        <pre className="agent-output" role="region" tabIndex={0} aria-label="Workspace diff">{run.packet.diff || "No file changes."}</pre>
      </Stack> : <Text>No evidence packet was captured.</Text>}</Tabs.Panel>
      <Tabs.Panel value="checks" pt="md"><Stack gap="sm">{run.packet ? <ul className="result-list" aria-label="Check results">
        {run.packet.checks.map((check, index) => { const result = CHECK_RESULT[checkResult(check.exitCode)]; return <li key={`${index}:${check.label}`} className="result-row"><StatusIcon spec={result} /><span className="result-row-title">{check.label}: {check.exitCode === 0 ? "passed" : `failed (${check.exitCode ?? "interrupted"})`}</span><details><summary>Output</summary><pre className="agent-output" role="region" aria-label={`${check.label} output`} tabIndex={0}>{check.output || "No output."}</pre></details></li>; })}
        {run.checks.filter(configured => !run.packet!.checks.some(done => done.label === configured.label)).map(pending => <li key={pending.label} className="result-row"><StatusIcon spec={CHECK_RESULT["not-run"]} /><span className="result-row-title">{pending.label}</span><span className="result-row-detail">Not run on this revision</span></li>)}
      </ul> : <Text>No check evidence was recorded.</Text>}</Stack></Tabs.Panel>
    </Tabs>
    <details className="quiet-details"><summary>Workspace and session diagnostics</summary><Text size="sm">Turn {run.turn} · {run.sessionId ? `Session ${run.sessionId}` : "Session not started"}</Text>{run.workspace && <Text size="sm">Workspace: {run.workspace}<br />Branch: {run.branch}</Text>}</details>
    <EvidenceHistory id={id} history={history} />
  </Stack>;
}
