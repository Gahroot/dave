import { useState } from "react";
import { Alert, Button, Group, Modal, SegmentedControl, Stack, Text, Textarea, TextInput } from "@mantine/core";
import type { ChannelKind } from "../../../channels/types.ts";
import { channelsApi } from "../../channels-api.ts";
import { portfolioChanged } from "../../channels-store.tsx";
import { channelLink } from "../../navigation.ts";
import { errorText } from "../channel/parts.tsx";

/** Create a channel: a name the owner recognises, an optional client and purpose. Then choose its sources. */
export function CreateChannelModal({ opened, onClose, groups = [] }: { opened: boolean; onClose: () => void; groups?: readonly string[] }) {
  const [name, setName] = useState(""), [client, setClient] = useState(""), [kind, setKind] = useState<ChannelKind>("client");
  const [purpose, setPurpose] = useState(""), [group, setGroup] = useState("");
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  const reset = () => { setName(""); setClient(""); setKind("client"); setPurpose(""); setGroup(""); setError(""); };
  const create = async () => {
    if (!name.trim() || busy) return;
    setBusy(true); setError("");
    try {
      const detail = await channelsApi.create({ name: name.trim(), client: kind === "client" ? client.trim() || null : null, kind, purpose: purpose.trim() || null, group: group.trim() || null });
      portfolioChanged();
      reset(); onClose();
      window.location.hash = channelLink(detail.channel.id, "sources", { setup: true });
    } catch (e) { setError(errorText(e)); }
    finally { setBusy(false); }
  };
  return <Modal opened={opened} onClose={onClose} title="New channel" centered size="lg">
    <form onSubmit={e => { e.preventDefault(); void create(); }}>
      <Stack gap="sm">
        <TextInput label="Name" description="The name you use in conversation, e.g. “Northline Phase 1”." required value={name} onChange={e => setName(e.currentTarget.value)} data-autofocus maxLength={120} />
        <div><Text size="sm" fw={500} mb={4}>Kind</Text>
          <SegmentedControl value={kind} onChange={v => setKind(v as ChannelKind)} data={[{ value: "client", label: "Client engagement" }, { value: "internal", label: "Internal product" }]} /></div>
        {kind === "client" && <TextInput label="Client (optional)" description="Several channels can share a client without sharing history." value={client} onChange={e => setClient(e.currentTarget.value)} maxLength={120} />}
        <Textarea label="What belongs here (optional)" description="Which phases matter, what DAVE should ignore. You can explain the rest later." autosize minRows={2} maxRows={6} value={purpose} onChange={e => setPurpose(e.currentTarget.value)} />
        <TextInput label="Group (optional)" list="channel-groups" value={group} onChange={e => setGroup(e.currentTarget.value)} maxLength={80} />
        <datalist id="channel-groups">{groups.map(g => <option key={g} value={g} />)}</datalist>
        {error && <Alert color="red" role="alert">{error}</Alert>}
        <Group justify="flex-end"><Button variant="default" onClick={onClose}>Cancel</Button><Button type="submit" loading={busy} disabled={!name.trim()}>Create and choose sources</Button></Group>
      </Stack>
    </form>
  </Modal>;
}
