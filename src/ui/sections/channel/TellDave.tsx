import { useMemo, useRef, useState } from "react";
import { Alert, Button, Group, NativeSelect, Stack, Text, Textarea } from "@mantine/core";
import { Mic, Paperclip, Send, X } from "lucide-react";
import type { ChannelDetail, EntryMedium, TalkResponse, UpdateEffect } from "../../../channels/types.ts";
import { channelsApi, type UploadedDocument } from "../../channels-api.ts";
import { portfolioChanged, usePortfolio } from "../../channels-store.tsx";
import { useVoice } from "../../voice/VoiceProvider.tsx";
import { channelLink } from "../../navigation.ts";
import { EffectView, errorText } from "./parts.tsx";

type Asking = Extract<TalkResponse, { needsChannel: true }>;

/**
 * "Tell DAVE": type or paste, dictate through the voice provider, or attach a photo or document. With no channel,
 * DAVE asks which channel before attributing anything (TalkResponse.needsChannel → /api/talk/:entryId/assign).
 */
export function TellDave({ channelId, compact = false, onDetail }: { channelId: string | null; compact?: boolean; onDetail?: (detail: ChannelDetail) => void }) {
  const [text, setText] = useState("");
  const [pasted, setPasted] = useState(false);
  const [doc, setDoc] = useState<UploadedDocument | null>(null);
  const [uploading, setUploading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [effect, setEffect] = useState<{ effect: UpdateEffect; detail: ChannelDetail } | null>(null);
  const [asking, setAsking] = useState<Asking | null>(null);
  const [pick, setPick] = useState("");
  const file = useRef<HTMLInputElement | null>(null);
  const voice = useVoice();
  const dictationStart = useRef<number | null>(null);
  const portfolio = usePortfolio();
  const channels = portfolio.home?.cards.filter(c => c.channel.state !== "archived") ?? [];

  // What the owner said aloud since pressing Dictate.
  const spoken = useMemo(() => {
    if (dictationStart.current === null) return "";
    return voice.entries.slice(dictationStart.current).flatMap(e => e.kind === "line" && e.line.role === "user" ? [e.line.text] : []).join(" ").trim();
  }, [voice.entries]);

  const medium = (): EntryMedium => doc?.kind.startsWith("image") ? "photo" : spoken && text.includes(spoken) ? "voice" : pasted ? "paste" : "text";
  const landed = (response: TalkResponse) => {
    if (response.needsChannel) { setAsking(response); setPick(response.candidates[0]?.channelId ?? ""); return; }
    setAsking(null);
    setEffect({ effect: response.effect, detail: response.detail });
    setText(""); setDoc(null); setPasted(false); dictationStart.current = null;
    onDetail?.(response.detail);
    portfolioChanged();
  };
  const send = async () => {
    const words = text.trim();
    if ((!words && !doc) || busy) return;
    setBusy(true); setError(""); setEffect(null);
    try {
      const request = { text: words, medium: medium(), documentId: doc?.id ?? null };
      landed(channelId ? await channelsApi.talkTo(channelId, request) : await channelsApi.talk(request));
    } catch (e) { setError(errorText(e, "DAVE could not take that in. Your words are still here.")); }
    finally { setBusy(false); }
  };
  const assign = async () => {
    if (!asking || !pick) return;
    setBusy(true); setError("");
    try { landed(await channelsApi.assign(asking.entry.id, pick)); }
    catch (e) { setError(errorText(e)); }
    finally { setBusy(false); }
  };
  const undo = async (changeId: string) => {
    if (!effect) return;
    setBusy(true); setError("");
    try { const detail = await channelsApi.undo(effect.detail.channel.id, changeId); setEffect({ effect: effect.effect, detail }); onDetail?.(detail); portfolioChanged(); }
    catch (e) { setError(errorText(e)); }
    finally { setBusy(false); }
  };
  const attach = async (picked: File | undefined) => {
    if (!picked) return;
    setUploading(true); setError("");
    try { setDoc(await channelsApi.upload(picked)); }
    catch (e) { setError(errorText(e)); }
    finally { setUploading(false); if (file.current) file.current.value = ""; }
  };
  const dictate = () => {
    dictationStart.current = voice.entries.length;
    voice.openPanel();
    if (voice.state.phase === "idle" || voice.state.phase === "ended") voice.start();
  };

  const placeholder = channelId ? "Tell DAVE what changed, in your own words. Fragments are fine." : "Say which channel, then what changed. DAVE asks if it is unclear.";
  return <Stack gap="sm" className={`tell-dave${compact ? " is-compact" : ""}`}>
    <form onSubmit={e => { e.preventDefault(); void send(); }}>
      <Stack gap="xs">
        <Textarea label="Tell DAVE" description={compact ? undefined : "Type or paste; dictate; or attach a photo of your notes. Questions and hypotheticals never change anything."}
          placeholder={placeholder} autosize minRows={compact ? 2 : 3} maxRows={12} value={text} disabled={busy}
          onChange={e => setText(e.currentTarget.value)} onPaste={() => setPasted(true)}
          onKeyDown={e => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); void send(); } }} />
        {doc && <Group gap="xs" className="tell-attachment"><Paperclip size={14} aria-hidden="true" /><Text size="sm">{doc.name}</Text>
          <Button size="xs" variant="subtle" color="dark" leftSection={<X size={14} aria-hidden="true" />} onClick={() => setDoc(null)}>Remove</Button></Group>}
        {spoken && !text.includes(spoken) && <Group gap="xs"><Text size="sm" c="dimmed">You said: “{spoken.length > 140 ? `${spoken.slice(0, 140)}…` : spoken}”</Text>
          <Button size="xs" variant="default" onClick={() => setText(t => (t ? `${t} ${spoken}` : spoken))}>Use what I said</Button></Group>}
        <Group gap="xs" justify="space-between">
          <Group gap="xs">
            <Button variant="default" leftSection={<Mic size={16} aria-hidden="true" />} onClick={dictate} disabled={busy}>Dictate</Button>
            <Button variant="default" leftSection={<Paperclip size={16} aria-hidden="true" />} loading={uploading} disabled={busy} onClick={() => file.current?.click()}>Attach photo or document</Button>
            <input ref={file} type="file" hidden accept="image/*,.pdf,.docx,.txt,.md,.csv,.html,.rtf" onChange={e => void attach(e.currentTarget.files?.[0])} aria-label="Choose a photo or document" />
          </Group>
          <Button type="submit" leftSection={<Send size={16} aria-hidden="true" />} loading={busy} disabled={!text.trim() && !doc}>Tell DAVE</Button>
        </Group>
      </Stack>
    </form>
    {error && <Alert color="red" role="alert" title="Not saved yet">{error}</Alert>}
    {asking && <Alert color="gray" title="Which channel is this about?" className="tell-asking">
      <Stack gap="xs">
        <Text size="sm">DAVE keeps your words but attributes nothing until you choose.</Text>
        {asking.candidates.length > 0 && <ul className="effect-list">{asking.candidates.map(c => <li key={c.channelId}><strong>{c.name}</strong> <span className="why-detail">{c.why}</span></li>)}</ul>}
        <Group align="flex-end" gap="xs">
          <NativeSelect label="Channel" value={pick} onChange={e => setPick(e.currentTarget.value)}
            data={[{ value: "", label: "Choose a channel" }, ...asking.candidates.map(c => ({ value: c.channelId, label: c.name })),
              ...channels.filter(c => !asking.candidates.some(x => x.channelId === c.channel.id)).map(c => ({ value: c.channel.id, label: c.channel.name }))]} />
          <Button onClick={() => void assign()} disabled={!pick} loading={busy}>Use this channel</Button>
        </Group>
      </Stack>
    </Alert>}
    {effect && <div className="tell-effect" role="status">
      {!channelId && <Text size="sm">Added to <a href={channelLink(effect.detail.channel.id)}>{effect.detail.channel.name}</a>.</Text>}
      <EffectView effect={effect.effect} detail={effect.detail} onUndo={id => void undo(id)} busy={busy} />
    </div>}
  </Stack>;
}
