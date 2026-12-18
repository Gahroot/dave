import { useEffect, useState } from "react";
import { Button, Text, TextInput } from "@mantine/core";
import { Check, Search, X } from "lucide-react";
import type { AskMeetingRef } from "../../../ask/types.ts";
import { askApi } from "../../ask-api.ts";
import { meetingDay } from "../../ask-model.ts";

/** Pick one meeting to talk to. Newest first; search by title, person, company or date. */
export function MeetingPicker({ selected, onPick, onClear }: { selected: string | null; onPick: (m: AskMeetingRef) => void; onClear: () => void }) {
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<AskMeetingRef[] | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const ctl = new AbortController();
    const timer = window.setTimeout(() => {
      askApi.meetings(query.trim(), 30, ctl.signal).then(r => { setFound(r.meetings); setFailed(false); }).catch(() => { if (!ctl.signal.aborted) setFailed(true); });
    }, 150);
    return () => { window.clearTimeout(timer); ctl.abort(); };
  }, [query]);
  return <div className="ask-meeting-picker">
    <TextInput data-autofocus placeholder="Search meetings: title, person, company, 2026-11…" aria-label="Search meetings" leftSection={<Search size={14} aria-hidden="true" />}
      value={query} onChange={e => setQuery(e.currentTarget.value)} maxLength={100}
      onKeyDown={e => { if (e.key === "Enter" && found?.[0]) { e.preventDefault(); onPick(found[0]); } }} />
    {failed && <Text size="xs" c="red" mt={6}>Could not load meetings. Try again.</Text>}
    {found && found.length === 0 && <Text size="xs" c="dimmed" mt={6}>No meeting matches.</Text>}
    {found && found.length > 0 && <ul className="ask-meeting-list" aria-label="Meetings">
      {found.map(m => <li key={m.recordingId}>
        <button type="button" aria-pressed={m.recordingId === selected} onClick={() => onPick(m)}>
          <span className="ask-meeting-title">{m.title}{m.recordingId === selected && <Check size={12} aria-hidden="true" />}</span>
          <span className="ask-muted">{meetingDay(m.at)}{m.participants.length ? ` · ${m.participants.slice(0, 3).join(", ")}${m.participants.length > 3 ? ` +${m.participants.length - 3}` : ""}` : ""}{m.searchable ? "" : " · no transcript yet"}</span>
        </button>
      </li>)}
    </ul>}
    {selected && <Button mt={6} size="xs" variant="subtle" color="gray" leftSection={<X size={12} aria-hidden="true" />} onClick={onClear}>All meetings</Button>}
  </div>;
}
