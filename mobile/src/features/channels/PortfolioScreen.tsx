/**
 * Portfolio (home): the owner's channels in the owner's order. Each row says the current direction,
 * where things stand and what needs the owner. Quiet rows recede; "Could not check" is marked, never quiet.
 * Nothing here ranks, reorders or creates channels on its own; pin, pause and reorder happen on the desktop.
 */
import { useRef, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { useRouter } from "expo-router";
import { Pin, Plus } from "lucide-react-native";
import type { PortfolioHome } from "../../../../src/channels/types.ts";
import { describeError } from "../../lib/api";
import { useApi } from "../../lib/connection";
import { useResource } from "../../lib/useResource";
import { Banner, Button, Divider, EmptyState, ErrorState, Inline, LoadingState, Panel, Row, Screen, Stack, TextField, tick } from "../../ui/primitives";
import { StatusMark } from "../../ui/status";
import { colors, space, text } from "../../ui/theme";
import { createChannel, paths } from "./api";
import { CLIENT_MAX, NAME_MAX, newChannelBody, newChannelProblem, portfolioNote, portfolioRows, type PortfolioRow } from "./model";
import { CHECK_SPEC, cardSpec } from "./specs";

export function PortfolioScreen() {
  const home = useResource<PortfolioHome>(paths.portfolio, { pollMs: 60_000 });
  const [creating, setCreating] = useState(false);
  const data = home.data;

  if (!data) return <Screen>{home.error ? <ErrorState message={home.error} onRetry={() => void home.reload()} /> : <LoadingState label="Loading your channels…" />}</Screen>;
  const rows = portfolioRows(data);
  const showForm = creating || data.firstRun || rows.length === 0;

  return <Screen refreshing={home.refreshing} onRefresh={() => void home.reload()}>
    {home.error && <Banner tone="red" title="Couldn't refresh" message={`${home.error} Showing the last loaded portfolio.`} />}
    {rows.length === 0
      ? <Panel><EmptyState title="No channels yet" message="A channel is one engagement: the name you use for it, and optionally the client. Create your first one below; add its sources on your Mac." /></Panel>
      : <Panel title="Your channels" note={portfolioNote(data)} padded={false}
        actions={!showForm ? <Button title="New" icon={Plus} variant="subtle" compact accessibilityLabel="New channel" onPress={() => setCreating(true)} /> : undefined}>
        <Stack gap={0}>{rows.map((row, i) => <Stack key={row.id} gap={0}>{i > 0 && <Divider />}<ChannelRow row={row} /></Stack>)}</Stack>
      </Panel>}
    {showForm && <NewChannel first={rows.length === 0} onCancel={rows.length ? () => setCreating(false) : undefined}
      onCreated={() => { setCreating(false); void home.reload(); }} />}
  </Screen>;
}

function ChannelRow({ row }: { row: PortfolioRow }) {
  const router = useRouter();
  const spec = cardSpec(row.status);
  const label = [row.name, row.status.label, row.check?.label, row.needsMe].filter(Boolean).join(". ");
  return <View style={row.receded ? styles.receded : undefined}>
    <Row title={row.name} spec={spec} accessibilityLabel={label} onPress={() => router.push(`/channel/${row.id}`)}
      right={row.pinned ? <Pin size={14} color={colors.muted} accessibilityLabel="Pinned" /> : undefined}>
      <Stack gap={space.xxs}>
        {row.context ? <Text style={text.caption}>{row.context}</Text> : null}
        {row.direction ? <Text style={text.small} numberOfLines={2}>{row.direction}</Text> : null}
        {row.standing ? <Text style={text.muted} numberOfLines={2}>{row.standing}</Text> : null}
        <Text style={[text.small, row.status.key === "needs_me" && styles.bold]} numberOfLines={3}>{row.needsMe}</Text>
        {row.check && <StatusMark spec={row.check.tone === "red" ? CHECK_SPEC.unchecked : CHECK_SPEC.partial}>
          {row.check.detail ? `${row.check.label}: ${row.check.detail}` : row.check.label}
        </StatusMark>}
        {row.nextDate ? <Text style={text.caption}>{`Next: ${row.nextDate}`}</Text> : null}
      </Stack>
    </Row>
  </View>;
}

/** The owner creates channels; nothing else does. POST /api/channels {name, client?}. */
function NewChannel({ first, onCancel, onCreated }: { first: boolean; onCancel?: () => void; onCreated: () => void }) {
  const api = useApi();
  const router = useRouter();
  const [name, setName] = useState("");
  const [client, setClient] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [touched, setTouched] = useState(false);
  const lock = useRef(false);
  const problem = newChannelProblem(name, client);

  const create = async () => {
    setTouched(true);
    if (problem || lock.current) return;
    lock.current = true; setBusy(true); setError(null);
    try {
      const detail = await createChannel(api, newChannelBody(name, client));
      tick();
      setName(""); setClient(""); setTouched(false);
      onCreated();
      router.push(`/channel/${detail.channel.id}`);
    } catch (e) {
      setError(describeError(e));
    } finally {
      lock.current = false; setBusy(false);
    }
  };

  return <Panel title={first ? "Create your first channel" : "New channel"} tone={first ? "blue" : undefined}
    note="Only channels you create appear here. Choose sources and phases on your Mac.">
    <Stack gap={space.sm}>
      <TextField label="Name" help="The name you use for it, e.g. “Acme portal”" value={name} onChangeText={setName} maxLength={NAME_MAX}
        editable={!busy} autoCapitalize="words" returnKeyType="next" error={touched ? problem : null} />
      <TextField label="Client (optional)" help="Leave empty for internal work" value={client} onChangeText={setClient} maxLength={CLIENT_MAX}
        editable={!busy} autoCapitalize="words" returnKeyType="done" onSubmitEditing={() => void create()} />
      {error && <Banner tone="red" title="Channel not created" message={error} />}
      <Inline>
        {onCancel && <Button title="Cancel" onPress={onCancel} disabled={busy} />}
        <Button title="Create channel" icon={Plus} variant="primary" loading={busy} disabled={busy} onPress={() => void create()} />
      </Inline>
    </Stack>
  </Panel>;
}

const styles = StyleSheet.create({
  receded: { opacity: 0.6 },
  bold: { fontWeight: "600" },
});
