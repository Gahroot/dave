import { useEffect, useState } from "react";
import { Alert, Button, Checkbox, Group, Modal, Stack, Text } from "@mantine/core";
import type { Line, Reminder } from "../../../channels/types.ts";
import { channelsApi } from "../../channels-api.ts";
import { portfolioChanged } from "../../channels-store.tsx";
import { defaultKeptReminders, remindersToCancel, shortDate } from "../../channels-model.ts";
import { DaveLoading } from "../../atmosphere/DaveStates.tsx";
import { errorText } from "../channel/parts.tsx";

/** Before pausing: near-term obligations that could be affected, and which reminders stay. */
export function PauseModal({ channel, onClose }: { channel: { id: string; name: string } | null; onClose: () => void }) {
  const [preview, setPreview] = useState<{ obligations: Line[]; reminders: Reminder[] } | null>(null);
  const [kept, setKept] = useState<string[]>([]);
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  useEffect(() => {
    if (!channel) return;
    setPreview(null); setError("");
    const ac = new AbortController();
    channelsApi.pausePreview(channel.id, ac.signal)
      .then(p => { setPreview(p); setKept(defaultKeptReminders(p.reminders)); })
      .catch(e => { if (!ac.signal.aborted) setError(errorText(e)); });
    return () => ac.abort();
  }, [channel]);
  const pause = async () => {
    if (!channel) return;
    setBusy(true); setError("");
    try {
      await channelsApi.patch(channel.id, { state: "paused" });
      for (const id of remindersToCancel(preview?.reminders ?? [], kept)) await channelsApi.setReminder(channel.id, id, "cancelled");
      portfolioChanged(); onClose();
    } catch (e) { setError(errorText(e)); }
    finally { setBusy(false); }
  };
  const active = preview?.reminders.filter(r => r.state === "active") ?? [];
  return <Modal opened={!!channel} onClose={onClose} title={channel ? `Pause ${channel.name}?` : "Pause"} centered size="lg">
    <Stack gap="sm">
      <Text size="sm">A paused channel stays in your portfolio for reference. DAVE stops raising it until you resume it.</Text>
      {!preview && !error && <DaveLoading line="Checking what is coming up…" rows={2} />}
      {preview && <>
        <Text fw={600} size="sm">Known near-term obligations</Text>
        {preview.obligations.length ? <ul className="effect-list">{preview.obligations.map(o => <li key={o.text}>{o.text}{o.consequence && <span className="why-detail">{o.consequence}</span>}</li>)}</ul>
          : <Text size="sm" c="dimmed">None known.</Text>}
        {active.length > 0 && <>
          <Text fw={600} size="sm">Reminders: keep the ones still relevant</Text>
          <Stack gap={6}>{active.map(r => <Checkbox key={r.id} checked={kept.includes(r.id)} label={`${r.text}${r.dueAt ? ` (${shortDate(r.dueAt)})` : ""}`}
            onChange={e => { const on = e.currentTarget.checked; setKept(k => on ? [...k, r.id] : k.filter(x => x !== r.id)); }} />)}</Stack>
        </>}
      </>}
      {error && <Alert color="red" role="alert">{error}</Alert>}
      <Group justify="flex-end"><Button variant="default" onClick={onClose}>Keep active</Button><Button onClick={() => void pause()} loading={busy} disabled={!preview}>Pause channel</Button></Group>
    </Stack>
  </Modal>;
}
