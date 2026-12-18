/** One meeting, read-only (Library): status, attendees, DAVE's summary and what was said, as evidence. */
import { useCallback, useState } from "react";
import { Linking, Text } from "react-native";
import { Stack as RouterStack, useFocusEffect } from "expo-router";
import { Calendar, ExternalLink, FileText, Users } from "lucide-react-native";
import type { MeetingDetail } from "../../../../src/meetings/types.ts";
import { ITEM_KIND_LABELS, MEETING_STATUS_LABELS } from "../../../../src/ui/meetings-model.ts";
import { ITEM_KIND, MEETING_STATUS } from "../../../../src/ui/status.ts";
import { ApiError, describeError } from "../../lib/api";
import { useApi } from "../../lib/connection";
import { Divider, EmptyState, ErrorState, Inline, LoadingState, Panel, Screen, Stack, Button } from "../../ui/primitives";
import { StatusMark } from "../../ui/status";
import { text } from "../../ui/theme";
import { MeetingItemRow } from "./MeetingItemRow";
import { attendeeText, durationMinutes, itemsByKind, meetingWhen } from "./model";

export function MeetingDetailScreen({ recordingId }: { recordingId: string }) {
  const api = useApi();
  const path = `/api/meetings/recordings/${encodeURIComponent(recordingId)}`;
  const [detail, setDetail] = useState<MeetingDetail | null>(null);
  const [missing, setMissing] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    try {
      const d = await api.get<MeetingDetail>(path);
      setDetail(d); setMissing(false); setLoadError("");
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) setMissing(true);
      else setLoadError(describeError(e));
    }
  }, [api, path]);
  const refresh = useCallback(async () => { setRefreshing(true); try { await load(); } finally { setRefreshing(false); } }, [load]);
  useFocusEffect(useCallback(() => { void load(); }, [load]));

  const header = (title: string) => <RouterStack.Screen options={{ title }} />;
  if (missing) return <Screen>{header("Meeting unavailable")}<Panel><EmptyState title="This meeting is not in DAVE" message="It may have been forgotten, or the link is out of date." /></Panel></Screen>;
  if (!detail) return <Screen>{header("Meeting")}{loadError ? <ErrorState title="Meeting unavailable" message={loadError} onRetry={() => void load()} /> : <LoadingState label="Loading meeting…" />}</Screen>;

  const link = detail.url ?? detail.shareUrl;
  const minutes = durationMinutes(detail);
  const byKind = itemsByKind(detail.items);
  const statusText = `${MEETING_STATUS_LABELS[detail.status]}${detail.skipReason ? `: ${detail.skipReason}` : ""}${detail.error ? `: ${detail.error}` : ""}`;

  return <Screen refreshing={refreshing} onRefresh={() => void refresh()}>
    {header(detail.title)}
    <Panel title={detail.title} spec={MEETING_STATUS[detail.status]}>
      <Stack gap={6}>
        <Text style={[text.small, { fontWeight: "600" }]}>{statusText}</Text>
        <StatusMark spec={{ tone: "gray", icon: Calendar, label: "" }}>{meetingWhen(detail.startedAt ?? detail.createdAt, true)}{minutes ? ` · ${minutes} min` : ""}</StatusMark>
        <StatusMark spec={{ tone: "gray", icon: Users, label: "" }}>{attendeeText(detail)}</StatusMark>
        {detail.projectName ? <Text style={text.caption}>{detail.projectName}</Text> : null}
      </Stack>
      {byKind.length > 0 && <Inline gap={12}>{byKind.map((g) => <StatusMark key={g.kind} spec={ITEM_KIND[g.kind]}>{`${g.items.length} ${ITEM_KIND_LABELS[g.kind].toLowerCase()}${g.items.length > 1 ? "s" : ""}`}</StatusMark>)}</Inline>}
      {link && <Inline><Button title="Open in Fathom" icon={ExternalLink} onPress={() => void Linking.openURL(link)} /></Inline>}
    </Panel>

    {detail.summary && <Panel title={detail.summary.headline} spec={{ tone: "gray", icon: FileText, label: "" }}>
      {detail.summary.overview ? <Text style={text.body} selectable>{detail.summary.overview}</Text> : null}
      {detail.summary.direction.length > 0 && <Stack gap={4}>
        <Text style={[text.small, { fontWeight: "600" }]}>Direction</Text>
        {detail.summary.direction.map((d) => <Text key={d} style={text.small} selectable>• {d}</Text>)}
      </Stack>}
    </Panel>}

    {byKind.map((group) => <Panel key={group.kind} title={`${ITEM_KIND_LABELS[group.kind]}${group.items.length > 1 ? "s" : ""}`} spec={ITEM_KIND[group.kind]} count={group.items.length} padded={false}>
      <Stack gap={0}>{group.items.map((item, i) => <Stack key={item.id} gap={0}>{i > 0 && <Divider />}<MeetingItemRow item={item} showKind={false} /></Stack>)}</Stack>
    </Panel>)}
  </Screen>;
}
