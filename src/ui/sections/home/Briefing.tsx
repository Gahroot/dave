import { useState } from "react";
import { Alert, Button, Group, MultiSelect, NativeSelect, Stack, Text, Textarea } from "@mantine/core";
import { Sparkles } from "lucide-react";
import type { BriefingResponse, ChannelCard } from "../../../channels/types.ts";
import { channelsApi } from "../../channels-api.ts";
import { channelLink } from "../../navigation.ts";
import { errorText } from "../channel/parts.tsx";

/** Ask across a named selection. Read-only: it creates no list and never reorders the portfolio. */
export function Briefing({ cards, groups }: { cards: readonly ChannelCard[]; groups: readonly string[] }) {
  const [ids, setIds] = useState<string[]>([]);
  const [group, setGroup] = useState("");
  const [question, setQuestion] = useState("");
  const [result, setResult] = useState<BriefingResponse | null>(null);
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  const ask = async () => {
    setBusy(true); setError("");
    try { setResult(await channelsApi.briefing({ channelIds: ids.length ? ids : undefined, group: group || undefined, question: question.trim() || undefined })); }
    catch (e) { setError(errorText(e)); }
    finally { setBusy(false); }
  };
  return <details className="app-panel panel-disclosure briefing">
    <summary><Sparkles size={16} aria-hidden="true" /> Ask across channels</summary>
    <div className="panel-disclosure-body">
      <form onSubmit={e => { e.preventDefault(); void ask(); }}>
        <Stack gap="sm">
          <Text size="sm" c="dimmed">A one-off briefing over the channels you name. It explains why each qualifies, keeps your order and adds nothing to maintain.</Text>
          <Group grow align="flex-start">
            <MultiSelect label="Channels" placeholder={ids.length ? undefined : "All active channels"} data={cards.map(c => ({ value: c.channel.id, label: c.channel.name }))} value={ids} onChange={setIds} searchable clearable />
            {groups.length > 0 && <NativeSelect label="Or a group" value={group} onChange={e => setGroup(e.currentTarget.value)} data={[{ value: "", label: "Any group" }, ...groups.map(g => ({ value: g, label: g }))]} />}
          </Group>
          <Textarea label="Question" placeholder="Only client work with an acceptance or payment decision this week." autosize minRows={2} value={question} onChange={e => setQuestion(e.currentTarget.value)} />
          <Group><Button type="submit" loading={busy}>Brief me</Button>{result && <Button variant="subtle" color="dark" onClick={() => setResult(null)}>Clear</Button>}</Group>
        </Stack>
      </form>
      {error && <Alert color="red" role="alert" mt="sm">{error}</Alert>}
      {result && <section className="briefing-result" aria-label="Briefing" role="status">
        {result.text && <Text className="effect-reply">{result.text}</Text>}
        {!result.interpreted && <Text size="sm" c="dimmed">DAVE's model was unavailable; this briefing uses only what each channel already records.</Text>}
        <ul className="briefing-list">{result.entries.map(entry => <li key={entry.channelId} data-qualifies={entry.qualifies}>
          <a href={channelLink(entry.channelId)}><strong>{entry.name}</strong></a>
          <span className="briefing-flag">{entry.qualifies ? "Qualifies" : "Does not qualify"}</span>
          <Text size="sm">{entry.why}</Text>
          {entry.summary && <Text size="sm" c="dimmed">{entry.summary}</Text>}
        </li>)}</ul>
      </section>}
    </div>
  </details>;
}
