/** The retired Agent desk's history: runs list with filters, read-only (web Work page). */
import { useState } from "react";
import { useLocalSearchParams, useRouter } from "expo-router";
import { RefreshCw } from "lucide-react-native";
import type { AgentOverview } from "../../../../src/agents/types.ts";
import { RUN_STATUS } from "../../../../src/ui/status.ts";
import { relative } from "../../../../src/ui/format.ts";
import { useResource } from "../../lib/useResource";
import { Banner, Button, Caption, Divider, EmptyState, Inline, LoadingState, Muted, Panel, Row, Screen, Segmented, Stack } from "../../ui/primitives";
import { StatusMark } from "../../ui/status";
import { space } from "../../ui/theme";
import { FILTERS, countRuns, inFilter, runFilter, runReason, type RunFilter } from "./model";

export function AgentDesk() {
  const params = useLocalSearchParams<{ filter?: string }>();
  const router = useRouter();
  const [filter, setFilter] = useState<RunFilter>(runFilter(params.filter));
  const { data, error, loading, refreshing, reload } = useResource<AgentOverview>("/api/agents", {});
  const runs = data?.runs.filter((run) => inFilter(run, filter)) ?? [];
  const count = (f: RunFilter) => data ? countRuns(data.runs, f) : 0;
  const attention = count("attention");

  return <Screen refreshing={refreshing} onRefresh={() => void reload()}>
    <Panel title="Agent desk history" note="Retired, read-only">
      <Muted>DAVE no longer runs agents. Work is proposed by DAVE, authorized by you in Pew and carried out by EZ Coder Play.</Muted>
      {data && <Stack gap={space.xs}>
        <StatusMark spec={attention ? RUN_STATUS.review : { ...RUN_STATUS.review, tone: "gray" }}>{`${attention} left unreviewed`}</StatusMark>
      </Stack>}
      <Divider />
      <Inline><Button compact variant="subtle" icon={RefreshCw} title="Refresh" onPress={() => void reload()} /></Inline>
    </Panel>
    {error && <Banner tone="red" title="Connection unavailable" message={`${error} Last loaded state may be out of date.`} />}
    {loading && !data && !error && <LoadingState label="Loading runs…" />}
    {data && <Panel title="Runs" padded={false}>
      <Stack gap={0} style={{ paddingHorizontal: space.md, paddingBottom: space.sm }}>
        <Segmented label="Run filters" value={filter} onChange={setFilter}
          options={FILTERS.map(([value, label]) => ({ value, label, count: count(value), tone: value === "attention" ? "amber" as const : undefined }))} />
      </Stack>
      {runs.map((run, i) => {
        const spec = RUN_STATUS[run.status];
        const reason = runReason(run);
        return <Stack key={run.id} gap={0}>
          {i > 0 && <Divider />}
          <Row title={run.title} spec={spec} onPress={() => router.push(`/agents/${run.id}`)}
            accessibilityLabel={`${run.title}, ${spec.label}, ${run.projectName}`}
            subtitle={<Stack gap={space.xxs}>
              <Inline><Caption>{`${run.projectName} · ${relative(run.updatedAt)}`}</Caption><StatusMark spec={spec} /></Inline>
              {!!reason && <Caption>{reason}</Caption>}
            </Stack>} />
        </Stack>;
      })}
      {!runs.length && <Stack style={{ paddingHorizontal: space.lg }}>
        <EmptyState title={data.runs.length ? "No runs match this filter" : "No agent runs recorded"} message="The Agent desk was retired before it ran anything here." />
      </Stack>}
      {data.runs.length === 200 && <Stack style={{ padding: space.lg }}><Caption>Showing the latest 200 loaded runs, with unresolved work first.</Caption></Stack>}
    </Panel>}
  </Screen>;
}
