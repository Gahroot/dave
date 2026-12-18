/**
 * One channel: the overview (headline, what needs you, waiting on, can wait, changed since you last looked,
 * risks and uncertainties), acceptance per phase, briefs to read and copy, "Tell DAVE" with Undo per change,
 * and "Ask" (short answer first). Marks the channel viewed once its detail has been shown.
 * Pin, pause and reorder stay on the desktop; their state is shown here.
 */
import { useEffect, useRef, useState } from "react";
import { Alert, Linking, Text, View, StyleSheet } from "react-native";
import { Stack as RouterStack } from "expo-router";
import * as ImagePicker from "expo-image-picker";
import { File } from "expo-file-system";
import { Archive, Camera, ClipboardList, FileText, ImagePlus, ListChecks, MessageCircleQuestion, Pause, Pin, Send, Sparkles, Undo2 } from "lucide-react-native";
import type { AcceptanceView, AskResponse, Brief, ChannelDetail, UpdateEffect } from "../../../../src/channels/types.ts";
import { MAX_UPLOAD_BYTES } from "../../../../src/mobile/protocol.ts";
import { relative } from "../../../../src/ui/format.ts";
import { ApiError, describeError } from "../../lib/api";
import { useApi } from "../../lib/connection";
import { useResource } from "../../lib/useResource";
import {
  Banner, Button, Caption, CopyButton, Disclosure, Divider, EmptyState, ErrorState, Inline, LoadingState, Muted, Panel, Row, Screen, Small, Stack, TextField, tick,
} from "../../ui/primitives";
import { CountPill, StatusMark } from "../../ui/status";
import { colors, radius, space, text } from "../../ui/theme";
import { ask, markViewed, paths, talk, undoChange, uploadPhoto, type AcceptanceResponse, type BriefsResponse } from "./api";
import {
  ASK_MAX, BRIEF_STATUS_LABEL, CATCH_ME_UP, DECISION_LABEL, PHASE_STATUS_LABEL, PHOTO_NOTE_TEXT, STAGE_LABEL, STATE_LABEL, TALK_MAX,
  acceptanceCounts, acceptanceShort, effectChanges, effectNote, lineDetail, overviewSections, type OverviewSection,
} from "./model";
import { verificationSpec } from "./specs";

export function ChannelScreen({ id }: { id: string }) {
  const api = useApi();
  const channel = useResource<ChannelDetail>(paths.channel(id));
  const acceptance = useResource<AcceptanceResponse>(paths.acceptance(id));
  const briefs = useResource<BriefsResponse>(paths.briefs(id));
  const detail = channel.data;

  // Mark viewed once, after the detail (with its "changed since you last looked") is on screen.
  const viewed = useRef(false);
  useEffect(() => {
    if (!detail || viewed.current) return;
    viewed.current = true;
    void markViewed(api, id).catch(() => { viewed.current = false; });
  }, [api, id, detail]);

  const reloadAll = () => { void channel.reload(); void acceptance.reload(); void briefs.reload(); };
  const header = (title: string) => <RouterStack.Screen options={{ title }} />;
  if (!detail) {
    const missing = channel.error && /not found|404/i.test(channel.error);
    return <Screen>{header("Channel")}
      {channel.error ? missing
        ? <Panel><EmptyState title="This channel is not in DAVE" message="It may have been archived or the link is out of date." /></Panel>
        : <ErrorState message={channel.error} onRetry={() => void channel.reload()} />
        : <LoadingState label="Loading channel…" />}
    </Screen>;
  }

  const u = detail.understanding;
  const c = detail.channel;
  const activePhases = detail.phases.filter((p) => p.status !== "closed");
  return <Screen refreshing={channel.refreshing} onRefresh={reloadAll}>
    {header(c.name)}
    {channel.error && <Banner tone="red" title="Couldn't refresh" message={`${channel.error} Showing the last loaded state.`} />}

    <Panel title={c.name} note={[c.client, c.kind === "internal" ? "Internal" : null].filter(Boolean).join(" · ") || undefined}>
      <Stack gap={space.sm}>
        {(c.pinned || c.state !== "active") && <Inline gap={space.md}>
          {c.pinned && <StatusMark spec={{ tone: "gray", icon: Pin, label: "" }}>Pinned</StatusMark>}
          {c.state === "paused" && <StatusMark spec={{ tone: "gray", icon: Pause, label: "" }}>{`${STATE_LABEL.paused}${c.pausedAt ? ` ${relative(c.pausedAt)}` : ""}`}</StatusMark>}
          {c.state === "archived" && <StatusMark spec={{ tone: "gray", icon: Archive, label: "" }}>{STATE_LABEL.archived}</StatusMark>}
        </Inline>}
        <Text style={text.body} selectable>{u.headline}</Text>
        {u.objective && <Small selectable>{`Objective: ${u.objective.text}`}</Small>}
        {u.direction.length > 0 && <Stack gap={space.xxs}>
          <Text style={[text.small, styles.bold]}>Current direction</Text>
          {u.direction.map((l, i) => <Text key={i} style={text.small} selectable>• {l.text}</Text>)}
        </Stack>}
        {activePhases.length > 0 && <Caption>{activePhases.map((p) => `${p.name} (${STAGE_LABEL[p.stage]}, ${PHASE_STATUS_LABEL[p.status].toLowerCase()})`).join(" · ")}</Caption>}
        {u.provisional && <Banner tone="violet" title="Provisional" message={u.provisionalWhy ?? "DAVE has read few sources for this channel so far."} />}
        <Caption>Pin, pause and reorder from DAVE on your Mac.</Caption>
      </Stack>
    </Panel>

    {overviewSections(detail).map((s) => <OverviewPanel key={s.key} section={s} />)}
    <CoveragePanel detail={detail} />

    <TellDave id={id} detail={detail} onReload={reloadAll} onDetail={(next) => { channel.setData(next); void acceptance.reload(); void briefs.reload(); }} />
    <AskPanel id={id} />

    <AcceptancePanels views={acceptance.data?.phases ?? null} error={acceptance.error} detail={detail} />
    <BriefsPanel briefs={briefs.data?.briefs ?? null} error={briefs.error} />
  </Screen>;
}

function OverviewPanel({ section }: { section: OverviewSection }) {
  return <Panel title={section.title} count={section.lines.length || undefined} tone={section.key === "needsMe" && section.lines.length ? "amber" : undefined}>
    {section.lines.length === 0 && section.empty ? <Small>{section.empty}</Small> : <Stack gap={space.sm}>
      {section.lines.map((line, i) => { const more = lineDetail(line); return <View key={i} style={styles.line}>
        <Text style={text.small} selectable>{line.text}</Text>
        {more ? <Text style={text.caption} selectable>{more}</Text> : null}
      </View>; })}
    </Stack>}
  </Panel>;
}

/** Shown only when DAVE could not read everything: "could not check" is never presented as quiet. */
function CoveragePanel({ detail }: { detail: ChannelDetail }) {
  const cov = detail.coverage;
  const gaps = cov.unavailable + cov.partial + cov.missing;
  if (cov.selected > 0 && gaps === 0 && cov.notes.length === 0) return null;
  return <Panel title="What DAVE could read" tone={gaps ? "amber" : undefined}
    note={cov.selected === 0 ? "No sources selected yet. Choose them on your Mac." : `${cov.readable} of ${cov.selected} sources readable${cov.reviewing ? `, ${cov.reviewing} being read` : ""}`}>
    <Stack gap={space.xs}>
      {cov.notes.map((n, i) => <Small key={i} selectable>{n}</Small>)}
      {cov.affected.map((a, i) => <Caption key={`a${i}`}>{`Affects: ${a.conclusion}`}</Caption>)}
    </Stack>
  </Panel>;
}

// ── Tell DAVE ────────────────────────────────────────────────────────────────

type UndoState = "busy" | "done" | "failed";

function TellDave({ id, detail, onDetail, onReload }: { id: string; detail: ChannelDetail; onDetail: (next: ChannelDetail) => void; onReload: () => void }) {
  const api = useApi();
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState<null | "text" | "photo">(null);
  const [error, setError] = useState<string | null>(null);
  const [effect, setEffect] = useState<UpdateEffect | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [undo, setUndo] = useState<Record<string, UndoState>>({});
  const lock = useRef(false);

  const send = async (kind: "text" | "photo", run: () => Promise<{ text: string; documentId: string | null }>) => {
    if (lock.current) return;
    lock.current = true; setBusy(kind); setError(null); setNotice(null);
    try {
      const body = await run();
      const res = await talk(api, id, { text: body.text, medium: kind === "photo" ? "photo" : "text", documentId: body.documentId });
      if (res.needsChannel) {
        setEffect(null);
        setNotice("DAVE saved this but could not tell which channel it belongs to. Pick the channel on your Mac.");
      } else {
        setEffect(res.effect); setUndo({}); onDetail(res.detail);
      }
      setDraft(""); tick();
    } catch (e) {
      if (!(e instanceof Cancelled)) setError(describeError(e));
    } finally {
      lock.current = false; setBusy(null);
    }
  };

  const sendText = () => { const t = draft.trim(); if (t) void send("text", async () => ({ text: t, documentId: null })); };
  const sendPhoto = (camera: boolean) => void send("photo", async () => {
    const photo = await pickPhoto(camera);
    if (!photo) throw new Cancelled();
    if (photo.size && photo.size > MAX_UPLOAD_BYTES) throw new Error("That photo is larger than 25 MB, the most DAVE accepts.");
    const bytes = await new File(photo.uri).bytes();
    const doc = await uploadPhoto(api, { name: photo.name, bytes });
    return { text: draft.trim() || PHOTO_NOTE_TEXT, documentId: doc.id };
  });

  const runUndo = async (changeId: string) => {
    if (undo[changeId] === "busy" || undo[changeId] === "done") return;
    setUndo((u) => ({ ...u, [changeId]: "busy" }));
    try { onDetail(await undoChange(api, id, changeId)); setUndo((u) => ({ ...u, [changeId]: "done" })); tick(); }
    catch (e) { setUndo((u) => ({ ...u, [changeId]: "failed" })); setError(describeError(e)); if (e instanceof ApiError && e.status === 409) onReload(); }
  };

  const rows = effect ? effectChanges(effect, detail.changes) : [];
  const note = effect ? effectNote(effect) : null;
  return <Panel title="Tell DAVE" note="An update about this channel. Questions go in Ask below; they never change anything.">
    <Stack gap={space.sm}>
      <TextField label="What happened" placeholder="e.g. Client signed off the importer; the sample arrives Thursday." value={draft} onChangeText={setDraft}
        multiline maxLength={TALK_MAX} editable={!busy} />
      {error && <Banner tone="red" title="That didn't go through" message={`${error} Your words are still here.`} />}
      {notice && <Banner tone="amber" title="Saved, not applied" message={notice} />}
      <Inline>
        <Button title="Tell DAVE" icon={Send} variant="primary" loading={busy === "text"} disabled={!!busy || !draft.trim()} onPress={sendText} />
        <Button title="Photo of a note" icon={Camera} loading={busy === "photo"} disabled={!!busy} accessibilityHint="Takes a photo of a handwritten note and sends it to DAVE with any words you typed" onPress={() => sendPhoto(true)} />
        <Button title="From photos" icon={ImagePlus} variant="subtle" disabled={!!busy} accessibilityLabel="Choose a photo of a note" onPress={() => sendPhoto(false)} />
      </Inline>
      {effect && <View style={styles.effect} accessibilityLiveRegion="polite">
        <Text style={text.small} selectable>{effect.reply}</Text>
        {note && <Caption>{note}</Caption>}
        {effect.question && <Banner tone="amber" title="One question" message={effect.question} />}
        {rows.length > 0 && <Stack gap={0}>{rows.map((r, i) => { const state = r.undone ? "done" : undo[r.id]; return <Stack key={r.id} gap={0}>{i > 0 && <Divider />}
          <View style={styles.changeRow}>
            <Text style={[text.small, styles.flex, state === "done" && styles.undone]} selectable>{r.summary}</Text>
            {state === "done" ? <Caption>Undone</Caption>
              : r.undoable ? <Button title="Undo" icon={Undo2} compact loading={state === "busy"} disabled={state === "busy"} accessibilityLabel={`Undo: ${r.summary}`} onPress={() => void runUndo(r.id)} />
              : null}
          </View>
          {state === "failed" && <Caption>Undo did not go through. Pull to refresh, then try again.</Caption>}
        </Stack>; })}</Stack>}
        {effect.unchanged.length > 0 && <Disclosure title="Already known" count={effect.unchanged.length}>
          {effect.unchanged.map((t, i) => <Small key={i} selectable>• {t}</Small>)}
        </Disclosure>}
        {effect.conflicts.map((c, i) => <Banner key={i} tone="amber" title={c.text} message={c.why} />)}
      </View>}
    </Stack>
  </Panel>;
}

class Cancelled extends Error {}

async function pickPhoto(camera: boolean): Promise<{ name: string; uri: string; size: number | null } | null> {
  const permission = camera ? await ImagePicker.requestCameraPermissionsAsync() : await ImagePicker.requestMediaLibraryPermissionsAsync();
  if (!permission.granted) {
    Alert.alert(camera ? "Camera access is off" : "Photo access is off", "Allow it for DAVE in Settings to share a photo of a note.", [
      { text: "Cancel", style: "cancel" }, { text: "Open Settings", onPress: () => { void Linking.openSettings(); } },
    ]);
    return null;
  }
  const options: ImagePicker.ImagePickerOptions = { mediaTypes: ["images"], quality: 0.7, allowsMultipleSelection: false };
  const result = camera ? await ImagePicker.launchCameraAsync(options) : await ImagePicker.launchImageLibraryAsync(options);
  const asset = result.canceled ? undefined : result.assets[0];
  return asset ? { name: asset.fileName ?? "note.jpg", uri: asset.uri, size: asset.fileSize ?? null } : null;
}

// ── Ask ──────────────────────────────────────────────────────────────────────

function AskPanel({ id }: { id: string }) {
  const api = useApi();
  const [question, setQuestion] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [answer, setAnswer] = useState<AskResponse | null>(null);
  const lock = useRef(false);

  const run = async (q: string) => {
    const text_ = q.trim();
    if (!text_ || lock.current) return;
    lock.current = true; setBusy(true); setError(null);
    try { setAnswer(await ask(api, id, text_)); }
    catch (e) { setError(describeError(e)); }
    finally { lock.current = false; setBusy(false); }
  };

  return <Panel title="Ask" note="Questions never change anything.">
    <Stack gap={space.sm}>
      <TextField label="Your question" placeholder={CATCH_ME_UP} value={question} onChangeText={setQuestion} maxLength={ASK_MAX}
        editable={!busy} returnKeyType="send" onSubmitEditing={() => void run(question)} />
      <Inline>
        <Button title="Catch me up" icon={Sparkles} variant="primary" loading={busy && !question.trim()} disabled={busy} onPress={() => void run(question.trim() || CATCH_ME_UP)} />
        <Button title="Ask" icon={MessageCircleQuestion} disabled={busy || !question.trim()} loading={busy && !!question.trim()} onPress={() => void run(question)} />
      </Inline>
      {error && <Banner tone="red" title="No answer" message={error} />}
      {answer && <View style={styles.effect} accessibilityLiveRegion="polite">
        <Text style={[text.body, styles.bold]} selectable>{answer.short}</Text>
        {!answer.interpreted && <Caption>Assembled from what DAVE has on record, without the model.</Caption>}
        {answer.detail && <Disclosure title="More detail"><Text style={text.small} selectable>{answer.detail}</Text></Disclosure>}
        {answer.uncertainties.length > 0 && <Stack gap={space.xxs}>
          <Text style={[text.caption, styles.bold]}>Not sure about</Text>
          {answer.uncertainties.map((u, i) => <Small key={i} selectable>• {u}</Small>)}
        </Stack>}
        {answer.refs.length > 0 && <Caption>{`From: ${answer.refs.map((r) => r.locator ? `${r.label} (${r.locator})` : r.label).join("; ")}`}</Caption>}
      </View>}
    </Stack>
  </Panel>;
}

// ── Acceptance ───────────────────────────────────────────────────────────────

function AcceptancePanels({ views, error, detail }: { views: AcceptanceView[] | null; error: string | null; detail: ChannelDetail }) {
  // Before (or without) the acceptance view, the understanding's counts still give the summary.
  if (!views) {
    const counts = detail.understanding.phases.flatMap((p) => p.acceptance ? [p.acceptance] : []);
    if (!counts.length && !error) return null;
    return <Panel title="Acceptance" spec={{ tone: "gray", icon: ListChecks, label: "" }}>
      <Stack gap={space.sm}>
        {counts.map((c) => <View key={c.phaseId}><Small strong>{c.phaseName}</Small><Small>{c.summary}</Small><Caption>{acceptanceShort(c)}</Caption></View>)}
        {error && <Caption>{`Outcome detail unavailable: ${error}`}</Caption>}
      </Stack>
    </Panel>;
  }
  if (!views.length) return null;
  return <>{views.map((v, i) => <Panel key={v.phase?.id ?? `none-${i}`} title={`Acceptance · ${v.phase?.name ?? "No phase"}`} spec={{ tone: "gray", icon: ListChecks, label: "" }}
    note={v.count.summary} padded={false}>
    <View style={styles.counts}>
      {acceptanceCounts(v.count).filter((n) => n.value > 0 || n.label === "Agreed").map((n) => <Inline key={n.label} gap={space.xs} wrap={false}>
        <CountPill value={n.value} tone={n.tone} /><Text style={text.caption}>{n.label}</Text></Inline>)}
    </View>
    {v.count.qualifier && <View style={styles.pad}><Caption>{v.count.qualifier}</Caption></View>}
    {v.outcomes.length === 0 && <View style={styles.pad}><Muted>No agreed outcomes in this phase yet.</Muted></View>}
    {v.outcomes.map((o) => { const spec = verificationSpec(o.verification); return <Stack key={o.id} gap={0}><Divider />
      <Row title={o.label ? `${o.label} ${o.promise}` : o.promise} spec={spec}>
        <StatusMark spec={spec}>{`${spec.label}: ${o.verificationWhy}`}</StatusMark>
        {o.decision && <Caption>{`${DECISION_LABEL[o.decision.kind]}${o.decision.by ? ` by ${o.decision.by}` : ""}${o.decision.basis === "owner_account" ? " (your account)" : ""}${o.decision.conditions ? `: ${o.decision.conditions}` : ""}`}</Caption>}
      </Row>
    </Stack>; })}
    {v.exceptions.length > 0 && <View style={styles.pad}><Disclosure title="Exceptions" count={v.exceptions.length}>
      {v.exceptions.map((l, i) => <Small key={i} selectable>• {l.text}</Small>)}
    </Disclosure></View>}
    {v.outside.length > 0 && <View style={styles.pad}><Disclosure title="Not counted" count={v.outside.length}>
      <Caption>Proposed, inferred, disputed, replaced or excluded outcomes. Visible, never counted.</Caption>
      {v.outside.map((o) => <Small key={o.id} selectable>{`• ${o.promise} (${o.basis.replace("_", " ")})`}</Small>)}
    </Disclosure></View>}
  </Panel>)}</>;
}

// ── Briefs ───────────────────────────────────────────────────────────────────

function BriefsPanel({ briefs, error }: { briefs: Brief[] | null; error: string | null }) {
  if (!briefs && !error) return null;
  return <Panel title="Briefs" spec={{ tone: "gray", icon: ClipboardList, label: "" }} count={briefs?.length || undefined}
    note="Drafts never authorize anything. Copy a goal or PRD to hand it on.">
    {error && !briefs ? <Caption>{`Briefs unavailable: ${error}`}</Caption>
      : !briefs?.length ? <Muted>No briefs yet. They are drafted from feedback on your Mac.</Muted>
      : <Stack gap={space.md}>{briefs.map((b, i) => <Stack key={b.id} gap={space.sm}>{i > 0 && <Divider />}
        <Inline gap={space.sm}>
          <FileText size={16} color={colors.muted} />
          <Text style={[text.small, styles.bold, styles.flex]} selectable>{b.title}</Text>
        </Inline>
        <Caption>{`${BRIEF_STATUS_LABEL[b.status]} · version ${b.version}${b.ownerEdited ? " · edited by you" : ""} · updated ${relative(b.updatedAt)}`}</Caption>
        {b.changeNote && <Caption>{`Changed: ${b.changeNote}`}</Caption>}
        <Text style={text.small} selectable>{b.goal}</Text>
        <Inline><CopyButton text={b.goal} label="Copy goal" /><CopyButton text={b.prd} label="Copy PRD" /></Inline>
        <Disclosure title="Read the PRD"><Text style={text.small} selectable>{b.prd}</Text></Disclosure>
      </Stack>)}</Stack>}
  </Panel>;
}

const styles = StyleSheet.create({
  bold: { fontWeight: "600" },
  flex: { flex: 1 },
  line: { gap: space.xxs },
  effect: { gap: space.sm, backgroundColor: colors.sunken, borderRadius: radius.md, padding: space.sm },
  changeRow: { flexDirection: "row", alignItems: "center", gap: space.sm, minHeight: 44 },
  undone: { textDecorationLine: "line-through", color: colors.muted },
  counts: { flexDirection: "row", flexWrap: "wrap", gap: space.md, paddingHorizontal: space.md, paddingBottom: space.sm },
  pad: { paddingHorizontal: space.md, paddingVertical: space.sm },
});
