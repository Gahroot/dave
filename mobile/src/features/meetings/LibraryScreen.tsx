/**
 * Library: search across history (notes, meeting items, meetings, documents, decisions) and the imported
 * meetings, read-only. Reading history never reactivates a queue; meeting items are evidence a channel cites.
 */
import { useRef, useState } from "react";
import { useRouter } from "expo-router";
import { CircleCheck, FileText, Handshake, History, Plug, Search, Settings, Unplug, type LucideIcon } from "lucide-react-native";
import type { HistoryHit } from "../../../../src/channels/types.ts";
import type { MeetingRow, MeetingsState } from "../../../../src/meetings/types.ts";
import { relative } from "../../../../src/ui/format.ts";
import { MEETING_STATUS_LABELS } from "../../../../src/ui/meetings-model.ts";
import { MEETING_STATUS } from "../../../../src/ui/status.ts";
import { describeError } from "../../lib/api";
import { useApi } from "../../lib/connection";
import { useResource } from "../../lib/useResource";
import { Banner, Button, Divider, EmptyState, ErrorState, Inline, LoadingState, Muted, Panel, Row, Screen, Stack, TextField } from "../../ui/primitives";
import { StatusMark, type StatusSpec } from "../../ui/status";
import { space } from "../../ui/theme";
import { fathomConnected, hitHref, meetingCountsText, meetingWhen, meetingsActive } from "./model";

const HIT_ICON: Readonly<Record<HistoryHit["kind"], LucideIcon>> = { note: FileText, item: Handshake, meeting: Handshake, document: FileText, decision: CircleCheck };
const HIT_LABEL: Readonly<Record<HistoryHit["kind"], string>> = { note: "Note", item: "From a meeting", meeting: "Meeting", document: "Document", decision: "Decision" };

export function LibraryScreen() {
  const router = useRouter();
  const status = useResource<MeetingsState>("/api/meetings/status");
  const active = meetingsActive(status.data);
  const recordings = useResource<{ meetings: MeetingRow[] }>("/api/meetings/recordings", { pollMs: active ? 5000 : undefined });
  const state = status.data;
  const connected = fathomConnected(state);
  const reload = () => { void status.reload(); void recordings.reload(); };

  return <Screen refreshing={status.refreshing || recordings.refreshing} onRefresh={reload}>
    <HistorySearch />
    <Panel title="Meetings" count={recordings.data?.meetings.length || undefined} padded={false}
      actions={<Button title="Fathom" icon={Settings} variant="subtle" compact accessibilityLabel="Fathom settings" onPress={() => router.push("/connections")} />}>
      {state && <Stack gap={space.sm} style={{ paddingHorizontal: space.md, paddingBottom: space.sm }}>
        <Inline gap={12}>
          <StatusMark spec={connected ? { tone: "green", icon: Plug, label: "Fathom connected" } : { tone: "gray", icon: Unplug, label: "Fathom not connected" }} />
          {state.sync.lastSuccessAt && <StatusMark spec={{ tone: "gray", icon: CircleCheck, label: "" }}>{`Checked ${relative(state.sync.lastSuccessAt)}`}</StatusMark>}
        </Inline>
        {!connected && <Muted>Connect Fathom in Connections to import meetings you recorded.</Muted>}
      </Stack>}
      {recordings.error && !recordings.data && <ErrorState message={recordings.error} onRetry={reload} />}
      {!recordings.data && !recordings.error && <LoadingState label="Loading meetings…" />}
      {recordings.data && recordings.data.meetings.length === 0 && <EmptyState title="No meetings imported yet" message={connected ? "DAVE checks Fathom every few minutes." : "Connect Fathom to start."} />}
      {recordings.data && recordings.data.meetings.length > 0 && <Stack gap={0}>{recordings.data.meetings.map((m, i) => {
        const sub = [meetingWhen(m.startedAt ?? m.createdAt), m.projectName ?? "", MEETING_STATUS_LABELS[m.status], m.status === "analyzed" ? meetingCountsText(m) : ""].filter(Boolean).join(" · ");
        return <Stack key={m.recordingId} gap={0}><Divider />
          <Row title={m.headline ?? m.title} subtitle={sub} spec={MEETING_STATUS[m.status]} showRail={false} onPress={() => router.push(`/meetings/${m.recordingId}`)} /></Stack>;
      })}</Stack>}
    </Panel>
  </Screen>;
}

/** GET /api/history/search?q= — read-only. */
function HistorySearch() {
  const api = useApi();
  const router = useRouter();
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<HistoryHit[] | null>(null);
  const [searched, setSearched] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const seq = useRef(0);

  const search = async () => {
    const query = q.trim();
    if (!query) return;
    const mine = ++seq.current;
    setBusy(true); setError(null);
    try {
      const res = await api.get<{ hits: HistoryHit[] }>(`/api/history/search?q=${encodeURIComponent(query)}`);
      if (mine === seq.current) { setHits(res.hits); setSearched(query); }
    } catch (e) {
      if (mine === seq.current) setError(describeError(e));
    } finally {
      if (mine === seq.current) setBusy(false);
    }
  };

  return <Panel title="Search history" spec={{ tone: "gray", icon: History, label: "" }} padded={false}>
    <Stack gap={space.sm} style={{ paddingHorizontal: space.md, paddingBottom: space.sm }}>
      <TextField label="Search notes, meetings, documents and decisions" value={q} onChangeText={setQ} maxLength={500}
        returnKeyType="search" onSubmitEditing={() => void search()} autoCorrect={false} />
      <Inline><Button title="Search" icon={Search} loading={busy} disabled={busy || !q.trim()} onPress={() => void search()} /></Inline>
      {error && <Banner tone="red" title="Search failed" message={error} />}
      {hits && hits.length === 0 && <Muted>{`Nothing found for “${searched}”.`}</Muted>}
    </Stack>
    {hits && hits.length > 0 && <Stack gap={0}>{hits.map((h) => {
      const href = hitHref(h);
      const spec: StatusSpec = { tone: "gray", icon: HIT_ICON[h.kind], label: HIT_LABEL[h.kind] };
      const sub = [HIT_LABEL[h.kind], h.projectName, h.at ? relative(h.at) : null].filter(Boolean).join(" · ");
      return <Stack key={`${h.kind}:${h.id}`} gap={0}><Divider />
        <Row title={h.text} subtitle={sub} spec={spec} showRail={false} onPress={href ? () => router.push(href) : undefined} /></Stack>;
    })}</Stack>}
  </Panel>;
}
