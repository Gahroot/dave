import { useCallback, useEffect, useState } from "react";
import { Alert, Button, Checkbox, Group, Modal, NativeSelect, NumberInput, Stack, Text, Textarea, TextInput } from "@mantine/core";
import { FileSearch, Lock, Plus } from "lucide-react";
import type { ChannelDetail, CommercialEventKind, CommercialView, TermKind, TriggerEvent } from "../../../channels/types.ts";
import { channelsApi } from "../../channels-api.ts";
import { COMMERCIAL_EVENT_LABELS, formatCents, options, parseCents, shortDate, TERM_KIND_LABELS, TRIGGER_LABELS } from "../../channels-model.ts";
import { TERM_STATE } from "../../status.ts";
import { StatusMark } from "../../components/Status.tsx";
import { DaveLoading } from "../../atmosphere/DaveStates.tsx";
import { errorText, Section, useAction } from "./parts.tsx";

/** Private commercial context. A missing payment record reads as "unknown", never as unpaid. */
export function Commercials({ channelId, detail }: { channelId: string; detail: ChannelDetail }) {
  const [view, setView] = useState<CommercialView | null>(null);
  const [loadError, setLoadError] = useState("");
  const [dialog, setDialog] = useState<"term" | "event" | null>(null);
  const { busy, error, run } = useAction();
  const load = useCallback(async (signal?: AbortSignal) => {
    try { const v = await channelsApi.commercials(channelId, signal); if (!signal?.aborted) { setView(v); setLoadError(""); } }
    catch (e) { if (!signal?.aborted) setLoadError(errorText(e)); }
  }, [channelId]);
  useEffect(() => { const ac = new AbortController(); void load(ac.signal); return () => ac.abort(); }, [load]);
  const docs = detail.sources.filter(s => s.kind === "document" && !s.removedAt);
  if (loadError) return <Alert color="red" role="alert" title="Commercials did not load">{loadError}</Alert>;
  if (!view) return <DaveLoading line="Reading the terms…" />;
  const lineFor = (termId: string) => view.lines.find(l => l.termId === termId);
  return <Stack gap="md">
    <Text size="sm" c="dimmed" className="private-note"><Lock size={14} aria-hidden="true" /> Private. Never included in client drafts, briefs or voice previews.</Text>
    {view.summary && <Text>{view.summary}</Text>}
    <Group gap="xs">
      <Button leftSection={<Plus size={16} aria-hidden="true" />} onClick={() => setDialog("term")}>Add term</Button>
      <Button variant="default" leftSection={<Plus size={16} aria-hidden="true" />} onClick={() => setDialog("event")}>Record event</Button>
      {docs.length > 0 && <Button variant="default" leftSection={<FileSearch size={16} aria-hidden="true" />} loading={busy} onClick={() => void run(() => channelsApi.extractCommercials(channelId, { documentIds: docs.map(d => d.ref) })).then(v => v && setView(v))}>Find terms in documents</Button>}
    </Group>
    {error && <Alert color="red" role="alert">{error}</Alert>}
    <Section id="com-terms" title="Terms">
      {view.terms.length ? <ul className="term-list">{view.terms.map(t => { const line = lineFor(t.id); return <li key={t.id} className="term">
        <div className="outcome-head"><span><strong>{TERM_KIND_LABELS[t.kind]}</strong> · {t.text}</span>{line && <StatusMark spec={TERM_STATE[line.state]}>{TERM_STATE[line.state].label}</StatusMark>}</div>
        <div className="line-meta"><span>{formatCents(t.amountCents, t.currency)}</span>
          {t.trigger && <span className="row-sep">On {TRIGGER_LABELS[t.trigger].toLowerCase()}{t.offsetDays ? ` + ${t.offsetDays} ${t.dayBasis ?? "calendar"} days` : ""}</span>}
          {t.fixedDate && <span className="row-sep">{shortDate(t.fixedDate)}</span>}
          <span className="row-sep">{t.basis === "documented" ? "Documented" : "Your account"}</span></div>
        {line && <Text size="sm">{line.explanation}{line.startsAt ? ` From ${shortDate(line.startsAt)}.` : ""}</Text>}
        {line && line.missing.length > 0 && <Text size="sm" c="dimmed">Missing: {line.missing.join("; ")}</Text>}
      </li>; })}</ul> : <Text size="sm" c="dimmed">No terms recorded. An internal project can work without any.</Text>}
    </Section>
    <Section id="com-events" title="Events">
      {view.events.length ? <ul className="effect-list">{view.events.map(e => <li key={e.id}><strong>{COMMERCIAL_EVENT_LABELS[e.kind]}</strong>{e.at ? `, ${shortDate(e.at)}` : ""}{e.amountCents !== null ? ` · ${formatCents(e.amountCents, e.currency)}` : ""}
        <span className="why-detail">{e.basis === "documented" ? "Documented" : "Your account"}{e.note ? ` · ${e.note}` : ""}</span></li>)}</ul>
        : <Text size="sm" c="dimmed">No events recorded. DAVE does not assume anything was invoiced or paid.</Text>}
    </Section>
    <TermDialog opened={dialog === "term"} channelId={channelId} detail={detail} onClose={() => setDialog(null)} onSaved={setView} />
    <EventDialog opened={dialog === "event"} channelId={channelId} view={view} onClose={() => setDialog(null)} onSaved={setView} />
  </Stack>;
}

function TermDialog({ opened, channelId, detail, onClose, onSaved }: { opened: boolean; channelId: string; detail: ChannelDetail; onClose: () => void; onSaved: (v: CommercialView) => void }) {
  const [kind, setKind] = useState<TermKind>("fee"), [text, setText] = useState(""), [amount, setAmount] = useState(""), [currency, setCurrency] = useState("USD");
  const [trigger, setTrigger] = useState<TriggerEvent | "">(""), [offset, setOffset] = useState<number | "">(""), [business, setBusiness] = useState(false);
  const [fixedDate, setFixedDate] = useState(""), [documented, setDocumented] = useState(true), [phaseId, setPhaseId] = useState("");
  const { busy, error, setError, run } = useAction();
  const save = async () => {
    const cents = amount.trim() ? parseCents(amount) : null;
    if (amount.trim() && cents === null) { setError("Enter the amount as a number, e.g. 12500 or 12,500.00."); return; }
    const v = await run(() => channelsApi.addTerm(channelId, { kind, text: text.trim(), basis: documented ? "documented" : "owner_account", amountCents: cents, currency: cents !== null ? currency.trim().toUpperCase() || null : null,
      trigger: trigger || null, offsetDays: offset === "" ? null : Number(offset), dayBasis: offset === "" ? null : business ? "business" : "calendar", fixedDate: fixedDate || null, phaseId: phaseId || null }));
    if (v) { onSaved(v); onClose(); setText(""); setAmount(""); }
  };
  return <Modal opened={opened} onClose={onClose} title="Add term" centered size="lg">
    <form onSubmit={e => { e.preventDefault(); void save(); }}><Stack gap="sm">
      <Group grow><NativeSelect label="Kind" value={kind} onChange={e => setKind(e.currentTarget.value as TermKind)} data={options(TERM_KIND_LABELS)} />
        {detail.phases.length > 0 && <NativeSelect label="Phase" value={phaseId} onChange={e => setPhaseId(e.currentTarget.value)} data={[{ value: "", label: "Whole engagement" }, ...detail.phases.map(p => ({ value: p.id, label: p.name }))]} />}</Group>
      <Textarea label="The term, in plain words" required autosize minRows={2} value={text} onChange={e => setText(e.currentTarget.value)} />
      <Group grow><TextInput label="Amount (optional)" placeholder="12,500.00" value={amount} onChange={e => setAmount(e.currentTarget.value)} /><TextInput label="Currency" value={currency} maxLength={3} onChange={e => setCurrency(e.currentTarget.value)} /></Group>
      <Group grow><NativeSelect label="Triggered by" value={trigger} onChange={e => setTrigger(e.currentTarget.value as TriggerEvent | "")} data={[{ value: "", label: "Not stated" }, ...options(TRIGGER_LABELS)]} />
        <NumberInput label="Days after" min={0} max={3650} value={offset} onChange={v => setOffset(typeof v === "number" ? v : "")} /></Group>
      {offset !== "" && <Checkbox label="Business days" checked={business} onChange={e => setBusiness(e.currentTarget.checked)} />}
      {trigger === "fixed_date" && <TextInput type="date" label="Date" value={fixedDate} onChange={e => setFixedDate(e.currentTarget.value)} />}
      <Checkbox label="It is in a document (otherwise it is kept as your account)" checked={documented} onChange={e => setDocumented(e.currentTarget.checked)} />
      {error && <Alert color="red" role="alert">{error}</Alert>}
      <Group justify="flex-end"><Button variant="default" onClick={onClose}>Cancel</Button><Button type="submit" loading={busy} disabled={!text.trim()}>Add term</Button></Group>
    </Stack></form>
  </Modal>;
}

function EventDialog({ opened, channelId, view, onClose, onSaved }: { opened: boolean; channelId: string; view: CommercialView; onClose: () => void; onSaved: (v: CommercialView) => void }) {
  const [kind, setKind] = useState<CommercialEventKind>("delivered"), [at, setAt] = useState(new Date().toISOString().slice(0, 10)), [amount, setAmount] = useState(""), [currency, setCurrency] = useState("USD");
  const [termId, setTermId] = useState(""), [note, setNote] = useState(""), [documented, setDocumented] = useState(false);
  const { busy, error, setError, run } = useAction();
  const save = async () => {
    const cents = amount.trim() ? parseCents(amount) : null;
    if (amount.trim() && cents === null) { setError("Enter the amount as a number."); return; }
    const v = await run(() => channelsApi.addEvent(channelId, { kind, basis: documented ? "documented" : "owner_account", at: at || null, amountCents: cents, currency: cents !== null ? currency.trim().toUpperCase() || null : null, termId: termId || null, note: note.trim() || null }));
    if (v) { onSaved(v); onClose(); setNote(""); setAmount(""); }
  };
  return <Modal opened={opened} onClose={onClose} title="Record event" centered>
    <form onSubmit={e => { e.preventDefault(); void save(); }}><Stack gap="sm">
      <NativeSelect label="What happened" value={kind} onChange={e => setKind(e.currentTarget.value as CommercialEventKind)} data={options(COMMERCIAL_EVENT_LABELS)} />
      <TextInput type="date" label="When" value={at} onChange={e => setAt(e.currentTarget.value)} />
      {view.terms.length > 0 && <NativeSelect label="Term (optional)" value={termId} onChange={e => setTermId(e.currentTarget.value)} data={[{ value: "", label: "None" }, ...view.terms.map(t => ({ value: t.id, label: `${TERM_KIND_LABELS[t.kind]}: ${t.text.slice(0, 60)}` }))]} />}
      <Group grow><TextInput label="Amount (optional)" value={amount} onChange={e => setAmount(e.currentTarget.value)} /><TextInput label="Currency" value={currency} maxLength={3} onChange={e => setCurrency(e.currentTarget.value)} /></Group>
      <TextInput label="Note (optional)" value={note} onChange={e => setNote(e.currentTarget.value)} />
      <Checkbox label="There is a record (invoice, receipt…)" checked={documented} onChange={e => setDocumented(e.currentTarget.checked)} />
      {error && <Alert color="red" role="alert">{error}</Alert>}
      <Group justify="flex-end"><Button variant="default" onClick={onClose}>Cancel</Button><Button type="submit" loading={busy}>Record</Button></Group>
    </Stack></form>
  </Modal>;
}
