import { useCallback, useEffect, useState } from "react";
import { Alert, Button, Group, Stack, Text } from "@mantine/core";
import { CircleCheck, Plug, Settings, Sparkles, Unplug } from "lucide-react";
import { StatusIcon, StatusMark } from "../components/Status.tsx";
import { MEETING_STATUS as MEETING_MARK } from "../status.ts";
import type { MeetingRow, MeetingsState } from "../../meetings/types.ts";
import { deliveryApi } from "../delivery-api.ts";
import { relative } from "../format.ts";
import { attendeeFaces, companyDomains, meetingDays, MEETING_STATUS_LABELS } from "../meetings-model.ts";
import { AvatarStack, DaveNote } from "./ask/Atmosphere.tsx";
import "./meetings.css";
import { libraryLink, settingsLink, type MeetingSection } from "../navigation.ts";
import { MeetingDetail } from "./MeetingDetail.tsx";
import { MeetingInstructions } from "./MeetingInstructions.tsx";

const SECTIONS: readonly { id: MeetingSection; label: string }[] = [
  { id: "list", label: "Meetings" },
  { id: "instructions", label: "Reading instructions" },
];
const errorText = (e: unknown) => e instanceof Error ? e.message : "Request failed. Retry.";

/**
 * Meetings from Fathom, inside the Library. A list and a detail page: no promise or client-ask queues. What a meeting
 * said stays available as evidence on its own page, and channels cite it.
 */
export function MeetingsView({ section, rec, paused = false }: { section: MeetingSection; rec: string | null; paused?: boolean }) {
  const [state, setState] = useState<MeetingsState | null>(null);
  const [meetings, setMeetings] = useState<MeetingRow[] | null>(null);
  const [error, setError] = useState(""), [version, setVersion] = useState(0);
  const reload = useCallback(() => setVersion(v => v + 1), []);

  useEffect(() => {
    const ac = new AbortController();
    void (async () => {
      try {
        const [s, m] = await Promise.all([
          deliveryApi<MeetingsState>("/api/meetings/status", undefined, ac.signal),
          deliveryApi<{ meetings: MeetingRow[] }>("/api/meetings/recordings", undefined, ac.signal),
        ]);
        if (!ac.signal.aborted) { setState(s); setMeetings(m.meetings); setError(""); }
      } catch (e) { if (!ac.signal.aborted) setError(errorText(e)); }
    })();
    return () => ac.abort();
  }, [version]);

  // Poll only while a sync or analysis is running, and only while visible.
  const active = !!state && (state.sync.running || !!state.analysis.running || state.analysis.queued.length > 0);
  useEffect(() => {
    if (!active || paused) return;
    const timer = setTimeout(() => { if (document.visibilityState === "visible") reload(); }, 3000);
    return () => clearTimeout(timer);
  }, [active, paused, state, reload]);

  if (rec) return <MeetingDetail recordingId={rec} back={libraryLink("meetings")} state={state} onChanged={reload} paused={paused} />;

  const connected = !!state?.key.saved && !!state.settings.connectedAt;
  return <Stack gap="md">
    <Group justify="space-between" wrap="wrap"><Text size="sm" c="dimmed">Meetings DAVE imported from Fathom. Opening one never adds work anywhere; channels cite what was said.</Text><Button component="a" href={settingsLink()} variant="subtle" color="dark" leftSection={<Settings size={16} aria-hidden="true" />}>Fathom settings</Button></Group>
    {state && <div className="count-strip" role="group" aria-label="Meeting sync">
      <StatusMark spec={connected ? { tone: "green", icon: Plug, label: "Fathom connected" } : { tone: "gray", icon: Unplug, label: "Fathom not connected" }} />
      <StatusMark spec={state.analysis.running ? { tone: "blue", icon: Sparkles, label: "", spin: false } : state.analysis.on ? { tone: "green", icon: Sparkles, label: "" } : { tone: "gray", icon: Sparkles, label: "" }}>{state.analysis.running ? `Analyzing${state.analysis.queued.length ? `, ${state.analysis.queued.length} waiting` : ""}` : state.analysis.on ? "Analysis on" : state.analysis.consentOutdated ? "Analysis paused" : "Analysis off"}</StatusMark>
      {state.sync.lastSuccessAt && <StatusMark spec={{ tone: "gray", icon: CircleCheck, label: "" }}>Checked {relative(state.sync.lastSuccessAt)}</StatusMark>}
    </div>}
    {state && !connected && <Alert color="gray" title="Import new meetings" icon={<Unplug size={18} aria-hidden="true" />}><a href={settingsLink()}>Connect Fathom</a> to import meetings you recorded.</Alert>}
    {state && connected && !state.analysis.on && <Text size="sm" c="dimmed">{state.analysis.consentOutdated ? "Automatic analysis is paused until you review what DAVE sends." : "Automatic analysis is off."} Open a meeting to analyze it, or turn analysis on in Fathom settings.</Text>}
    {state?.analysis.running && <Text size="sm" role="status" className="visually-hidden">Analyzing a meeting{state.analysis.queued.length ? `, ${state.analysis.queued.length} more waiting` : ""}…</Text>}
    {error && <Alert color="red" title="Meetings need attention" role="alert">{error}</Alert>}
    <nav className="workspace-filter" aria-label="Meeting sections">{SECTIONS.map(s => <a key={s.id} href={libraryLink("meetings", { view: s.id })} aria-current={section === s.id ? "true" : undefined}>{s.label}</a>)}</nav>
    {!meetings && !error && <DaveNote mood="thinking" title="Loading meetings…" live />}
    {section === "list" && meetings && (meetings.length === 0
      ? <div className="app-panel"><DaveNote mood="sleepy" title="No meetings imported yet">{connected ? "DAVE checks Fathom every 5 minutes." : "Connect Fathom to start."}</DaveNote></div>
      : <div className="mt-days" aria-label="Imported meetings">{meetingDays(meetings).map(day => <section key={day.day} className="mt-day" aria-label={day.label}>
        <h3 className="mt-day-label"><span className="mt-day-dot" aria-hidden="true" />{day.label}</h3>
        <div className="workspace-list app-panel mt-stagger">{day.meetings.map(m => { const spec = MEETING_MARK[m.status]; const faces = attendeeFaces(m.attendees); const companies = companyDomains(m.attendees); return <a key={m.recordingId} className="workspace-row mt-row" data-tone={m.status === "failed" ? "red" : undefined} href={libraryLink("meetings", { rec: m.recordingId })}>
        <span className="row-main">
          <StatusIcon spec={spec} />
          <span className="row-title">{m.headline ?? m.title}</span>
          <span className="row-aside mt-row-aside"><AvatarStack faces={faces.faces} more={faces.more} size={22} /><span>{new Date(m.startedAt ?? m.createdAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</span></span>
          <span className="row-sub">
            {companies.slice(0, 2).map(c => <span key={c} className="mt-company">{c}</span>)}
            {m.projectName && <span>{m.projectName}</span>}
            <StatusMark spec={spec}>{MEETING_STATUS_LABELS[m.status]}</StatusMark>
            {m.staleInstructions && <span className="row-sep">Analyzed with older instructions</span>}
            {(m.skipReason || m.error) && <span className="row-sep">{m.skipReason ?? m.error}</span>}
          </span>
        </span>
      </a>; })}</div></section>)}</div>)}

    {section === "instructions" && <div className="app-panel panel-body is-form"><MeetingInstructions state={state} onChanged={reload} /></div>}
  </Stack>;
}
