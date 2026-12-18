import { Linking, StyleSheet, Text, View } from "react-native";
import { ExternalLink } from "lucide-react-native";
import type { MeetingItem } from "../../../../src/meetings/types.ts";
import { ITEM_KIND_LABELS, ITEM_STATUS_LABELS, timestamp } from "../../../../src/ui/meetings-model.ts";
import { ITEM_KIND } from "../../../../src/ui/status.ts";
import { Button, Disclosure, Inline, Row, Stack } from "../../ui/primitives";
import { StatusMark } from "../../ui/status";
import { colors, space, text } from "../../ui/theme";
import { dueText, showStatusNote } from "./model";

/**
 * One promise, client ask or decision from a meeting, read-only: the words that were said and where.
 * These are evidence a channel can cite, not a queue to clear.
 */
export function MeetingItemRow({ item, showKind = true }: { item: MeetingItem; showKind?: boolean }) {
  const spec = ITEM_KIND[item.kind];
  const kindLabel = showKind ? ITEM_KIND_LABELS[item.kind] : "";
  const statusLabel = item.status !== "open" ? ITEM_STATUS_LABELS[item.status] : "";
  const due = dueText(item);
  const meetingUrl = item.meetingUrl;
  return <Row title={item.text} spec={spec} showRail={false}>
    <Stack gap={space.sm}>
      {(kindLabel || statusLabel || item.edited) && <Inline>
        {(kindLabel || statusLabel) ? <StatusMark spec={spec}>{[kindLabel, statusLabel].filter(Boolean).join(" · ")}</StatusMark> : null}
        {item.edited ? <Text style={text.caption}>Edited</Text> : null}
      </Inline>}
      {due ? <Text style={text.muted}>{due}</Text> : null}
      <View style={styles.quote}>
        <Text style={text.caption}>{item.speaker} · {timestamp(item.atSeconds)}</Text>
        <Text style={text.small} selectable>“{item.quote}”</Text>
        {meetingUrl && <Button title="Open in Fathom" icon={ExternalLink} variant="subtle" compact onPress={() => void Linking.openURL(meetingUrl)} />}
      </View>
      {item.feature && <Disclosure title={`Idea: ${item.feature.title}`}>
        <Text style={text.small} selectable>{item.feature.outcome}</Text>
        {item.feature.acceptance.map((check) => <Text key={check} style={text.small} selectable>• {check}</Text>)}
      </Disclosure>}
      {showStatusNote(item) && <Text style={text.muted} selectable>{item.statusNote}</Text>}
    </Stack>
  </Row>;
}

const styles = StyleSheet.create({
  quote: { borderLeftWidth: 2, borderLeftColor: colors.border, paddingLeft: space.sm, gap: space.xxs },
});
