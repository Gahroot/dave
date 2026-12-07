import { useEffect, useState } from "react";
import { Alert, Badge, Button, Group, Stack, Text } from "@mantine/core";
import { RefreshCw } from "lucide-react";
import type { AgentOverview, AgentRun } from "../../agents/types.ts";
import type { PlayEvidence, PlayJobEvidence } from "../../work/play-evidence.ts";
import { deliveryApi } from "../delivery-api.ts";
import { AgentRunWorkspace } from "./AgentRunWorkspace.tsx";
import { parseRoute, routeLink } from "../navigation.ts";
import { PageHeader, EmptyState } from "../components/WorkspacePrimitives.tsx";
import { StatusIcon, StatusMark } from "../components/Status.tsx";
import { RUN_STATUS, hasRail } from "../status.ts";
import { relative } from "../format.ts";

const errorText = (error: unknown) => error instanceof Error ? error.message : "Request failed.";
const base = (p: string) => p.split(/[\\/]/).filter(Boolean).at(-1) ?? p;
const STATE_WORDS: Record<PlayEvidence["state"], string> = {
  planning: "Planning", awaiting_approval: "Waiting for your approval", authorized: "Authorized", running: "Running", blocked: "Blocked", paused: "Paused",
  completed: "Reported done (not verified)", failed: "Failed", cancelled: "Cancelled", interrupted: "Interrupted", verified: "Verified by you in EZ Coder",
};
const CRITERION_WORDS = { claimed_pass: "claimed pass", claimed_fail: "claimed fail", unknown: "unknown" } as const;

function JobRow({ job }: { job: PlayJobEvidence }) {
  const observed = job.checks.filter(c => c.observed), claimed = job.checks.filter(c => !c.observed);
  return <li className="result-row play-job">
    <span className="result-row-title">{base(job.project)} · {job.state}{job.branch ? ` · ${job.branch}` : ""}</span>
    <span className="result-row-detail">{job.commits.length} commit(s) · {job.changedFiles.length} changed file(s){job.headCommit ? ` · head ${job.headCommit.slice(0, 10)}` : ""}</span>
    {!!job.criteria.length && <ul aria-label="Acceptance criteria (claimed)">{job.criteria.map(c => <li key={c.id}>{c.id}: {CRITERION_WORDS[c.status]}{c.note ? ` · ${c.note}` : ""}</li>)}</ul>}
    {!!observed.length && <Text size="sm">Observed checks: {observed.map(c => `${c.name} (exit ${c.exitCode ?? "?"})`).join(", ")}</Text>}
    {!!claimed.length && <Text size="sm" c="dimmed">Claimed checks: {claimed.map(c => `${c.name} (exit ${c.exitCode ?? "?"})`).join(", ")}</Text>}
    {!!job.blockers.length && <Text size="sm" c="orange">Blockers: {job.blockers.join("; ")}</Text>}
    {!!job.risks.length && <Text size="sm">Risks: {job.risks.join("; ")}</Text>}
  </li>;
}

/** Coordinated work as EZ Coder Play exported it. DAVE only reads these files; it never calls Play or starts work. */
function PlayWork({ refresh }: { refresh: number }) {
  const [data, setData] = useState<PlayEvidence[] | null>(null), [error, setError] = useState("");
  useEffect(() => {
    const ac = new AbortController();
    deliveryApi<{ objectives: PlayEvidence[] }>("/api/intel/work/play", undefined, ac.signal)
      .then(v => { if (!ac.signal.aborted) { setData(v.objectives); setError(""); } }).catch(e => { if (!ac.signal.aborted) setError(errorText(e)); });
    return () => ac.abort();
  }, [refresh]);
  return <section aria-label="EZ Coder Play work" className="app-panel panel-body">
    <Text fw={600}>Coordinated work (EZ Coder Play)</Text>
    <Text size="sm" c="dimmed">Read from EZ Coder Play's evidence files. Job results and criteria are claims until you verify them; a finished job never closes a promise here.</Text>
    {error && <Alert color="red" role="alert">{error}</Alert>}
    {data && !data.length && <Text size="sm">No EZ Coder Play work yet. Authorize work from a proposal in Pew.</Text>}
    {data?.map(o => <article key={o.objectiveId} className="play-objective" aria-label={`Play objective ${o.objectiveId}`}>
      <Group gap="xs"><Badge variant="light" color={o.state === "verified" ? "green" : o.state === "failed" || o.state === "blocked" ? "red" : "gray"}>{STATE_WORDS[o.state]}</Badge><Text size="sm">{o.proposalId ? `DAVE objective ${o.proposalId}` : "Not from a DAVE proposal"} · {o.objectiveId} · updated {relative(o.updatedAt)}</Text></Group>
      {o.verifiedBy && <Text size="sm">Verified in EZ Coder via {o.verifiedBy.via} {relative(o.verifiedBy.at)}. Closing the promise is still your separate decision in DAVE.</Text>}
      <ul className="result-list" aria-label="Jobs">{o.jobs.map(j => <JobRow key={j.jobId} job={j} />)}</ul>
    </article>)}
  </section>;
}

function History({ runs, selected, returnTo }: { runs: AgentRun[]; selected: string | null; returnTo: string | null }) {
  return <details className="quiet-details" open={!!selected}><summary>Agent desk history (retired, read-only) · {runs.length}</summary>
    <div className={`workspace-split${selected ? " has-selection" : ""}`}>
      <div className="workspace-list" aria-label="Agent runs">{runs.map(run => {
        const spec = RUN_STATUS[run.status];
        return <a key={run.id} id={`agent-row-${run.id}`} className="workspace-row" data-tone={hasRail(spec.tone) ? spec.tone : undefined} href={routeLink("agents", { return: returnTo }, run.id)} aria-current={run.id === selected ? "true" : undefined}>
          <span className="row-main"><StatusIcon spec={spec} /><span className="row-title">{run.title}</span><span className="row-aside">{relative(run.updatedAt)}</span>
            <span className="row-sub"><span>{run.projectName}</span><StatusMark spec={spec} /></span></span>
        </a>;
      })}{!runs.length && <EmptyState title="No agent runs recorded">The Agent desk was retired before it ran anything here.</EmptyState>}</div>
      {selected && <section className="workspace-detail" aria-label="Run workspace"><AgentRunWorkspace key={selected} id={selected} returnTo={returnTo} /></section>}
    </div>
  </details>;
}

/** The Work page: EZ Coder Play work (read-only) and the retired Agent desk's history. Nothing here starts work. */
export function AgentPlatform({ paused = false }: { paused?: boolean }) {
  const [data, setData] = useState<AgentOverview | null>(null), [error, setError] = useState("");
  const [route, setRoute] = useState(location.hash), [refresh, setRefresh] = useState(0);
  useEffect(() => { const update = () => setRoute(location.hash); window.addEventListener("hashchange", update); return () => window.removeEventListener("hashchange", update); }, []);
  useEffect(() => {
    const ac = new AbortController();
    deliveryApi<AgentOverview>("/api/agents", undefined, ac.signal).then(v => { if (!ac.signal.aborted) { setData(v); setError(""); } }).catch(e => { if (!ac.signal.aborted) setError(errorText(e)); });
    return () => ac.abort();
  }, [refresh]);
  const navigation = parseRoute(route);
  return <Stack gap="md" className="agent-desk" data-run-selected={!!navigation.runId}>
    <PageHeader title="Work" actions={<Button variant="subtle" color="dark" size="xs" disabled={paused} leftSection={<RefreshCw size={14} aria-hidden="true" />} onClick={() => setRefresh(v => v + 1)}>Refresh</Button>} />
    <Text size="sm">DAVE proposes work; you authorize it in Pew; EZ Coder Play carries it out. DAVE watches the evidence and never starts or closes anything on its own.</Text>
    <PlayWork refresh={refresh} />
    {error && <Alert title="Agent history unavailable" color="red" role="alert">{error}</Alert>}
    {data && <History runs={data.runs} selected={navigation.runId} returnTo={navigation.returnTo} />}
  </Stack>;
}
