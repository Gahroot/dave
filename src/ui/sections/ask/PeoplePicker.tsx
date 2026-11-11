import { useEffect, useRef, useState } from "react";
import { Combobox, Pill, PillsInput, useCombobox } from "@mantine/core";
import { UserRound } from "lucide-react";
import type { AskPerson } from "../../../ask/types.ts";
import { askApi } from "../../ask-api.ts";
import { relative } from "../../format.ts";
import { Avatar } from "./Atmosphere.tsx";

const EMAIL = /^[^\s@<>()",;:\\[\]]{1,64}@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i;

/**
 * "Meetings with…": type a name or an email and pick from people you have met,
 * like the To field of a mail app. Each pick narrows the chat to meetings with
 * that person (several people = meetings with any of them).
 */
export function PeoplePicker({ value, onChange, onNamed, autoFocus = false }: { value: string[]; onChange: (keys: string[]) => void; onNamed?: (key: string, name: string) => void; autoFocus?: boolean }) {
  const combobox = useCombobox({ onDropdownClose: () => combobox.resetSelectedOption() });
  const [query, setQuery] = useState("");
  const [people, setPeople] = useState<AskPerson[]>([]);
  // Names for the pills: what was picked, else the key itself (an email or a name).
  const labels = useRef(new Map<string, string>());
  useEffect(() => {
    const ctl = new AbortController();
    const timer = window.setTimeout(() => {
      askApi.people(query, 8, ctl.signal).then(r => {
        if (ctl.signal.aborted) return;
        for (const p of r.people) if (!labels.current.has(p.key)) labels.current.set(p.key, p.name);
        setPeople(r.people);
        combobox.selectFirstOption();
      }).catch(() => { if (!ctl.signal.aborted) setPeople([]); });
    }, query ? 90 : 0);
    return () => { window.clearTimeout(timer); ctl.abort(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query]);

  const shown = people.filter(p => !value.includes(p.key));
  const typedEmail = EMAIL.test(query.trim()) && !shown.some(p => p.email === query.trim().toLowerCase()) ? query.trim().toLowerCase() : null;
  const pick = (key: string, name?: string) => {
    if (name) { labels.current.set(key, name); onNamed?.(key, name); }
    if (!value.includes(key)) onChange([...value, key]);
    setQuery("");
    combobox.closeDropdown();
  };
  const remove = (key: string) => onChange(value.filter(v => v !== key));

  return <Combobox store={combobox} onOptionSubmit={v => { const p = people.find(x => x.key === v); pick(v, p?.name); }} withinPortal={false}>
    <Combobox.DropdownTarget>
      <PillsInput className="ask-people" size="sm" leftSection={<UserRound size={15} aria-hidden="true" />} onClick={() => combobox.openDropdown()} aria-label="Meetings with">
        <Pill.Group>
          {value.map(key => <Pill key={key} className="ask-person-pill" withRemoveButton onRemove={() => remove(key)} title={key}><Avatar name={labels.current.get(key) ?? key} seed={key} size={16} />{labels.current.get(key) ?? key}</Pill>)}
          <Combobox.EventsTarget>
            <PillsInput.Field
              autoFocus={autoFocus}
              value={query}
              placeholder={value.length ? "Add someone…" : "Meetings with… type a name or email"}
              aria-label="Type a name or email"
              onFocus={() => combobox.openDropdown()}
              onBlur={() => combobox.closeDropdown()}
              onChange={e => { setQuery(e.currentTarget.value); combobox.openDropdown(); combobox.updateSelectedOptionIndex(); }}
              onKeyDown={e => {
                if (e.key === "Backspace" && query.length === 0 && value.length) { e.preventDefault(); remove(value[value.length - 1]!); }
                // Enter with nothing highlighted still takes a typed email.
                if (e.key === "Enter" && typedEmail && combobox.getSelectedOptionIndex() < 0) { e.preventDefault(); pick(typedEmail); }
              }}
            />
          </Combobox.EventsTarget>
        </Pill.Group>
      </PillsInput>
    </Combobox.DropdownTarget>
    <Combobox.Dropdown hidden={shown.length === 0 && !typedEmail}>
      <Combobox.Options>
        {!query && shown.length > 0 && <Combobox.Header><span className="ask-muted">People you meet most</span></Combobox.Header>}
        {shown.map(p => <Combobox.Option value={p.key} key={p.key}>
          <div className="ask-person">
            <span className="ask-person-face"><Avatar name={p.name} seed={p.key} size={30} /></span>
            <span className="ask-person-name">{p.name}{p.companies.slice(0, 2).map(c => <span key={c} className="ask-company-chip">{c}</span>)}</span>
            <span className="ask-person-meta">{p.email && p.email !== p.name ? p.email : ""}</span>
            <span className="ask-person-count">{p.meetings} meeting{p.meetings === 1 ? "" : "s"} · last {relative(p.lastAt)}</span>
          </div>
        </Combobox.Option>)}
        {typedEmail && <Combobox.Option value={typedEmail} key="typed">Meetings with <strong>{typedEmail}</strong></Combobox.Option>}
      </Combobox.Options>
    </Combobox.Dropdown>
  </Combobox>;
}
