import { useState, type ReactNode } from "react";
import { Alert, Button, Group, Popover, Stack, Text } from "@mantine/core";
import { CircleHelp, Undo2 } from "lucide-react";
import type { ChannelDetail, Line, UpdateEffect } from "../../../channels/types.ts";
import { effectChanges, PARTY_LABELS, whyFor } from "../../channels-model.ts";

export const errorText = (e: unknown, fallback = "That did not go through. Try again."): string => e instanceof Error ? e.message : fallback;

/** "Why?" next to a line: where it came from, each with a way to open the source when there is one. */
export function WhyButton({ line, detail, label = "Why?" }: { line: Pick<Line, "refs" | "why">; detail: Pick<ChannelDetail, "facts" | "sources" | "channel">; label?: string }) {
  const items = whyFor(line, detail);
  if (!items.length && !line.why) return null;
  return <Popover width={340} position="bottom-start" withArrow shadow="md">
    <Popover.Target><button type="button" className="why-button" aria-label={`${label} Show where this comes from`}><CircleHelp size={14} aria-hidden="true" />{label}</button></Popover.Target>
    <Popover.Dropdown>
      <Stack gap={6}>
        {line.why && <Text size="sm">{line.why}</Text>}
        {items.length > 0 && <Text size="xs" fw={600} c="dimmed">Based on</Text>}
        <ul className="why-list">{items.map(item => <li key={item.key}>
          {item.link ? <a href={item.link} target={item.link.startsWith("/api/") ? "_blank" : undefined} rel="noreferrer">{item.label}</a> : <strong>{item.label}</strong>}
          {item.detail && <span className="why-detail">{item.detail}</span>}
        </li>)}</ul>
      </Stack>
    </Popover.Dropdown>
  </Popover>;
}

/** A list of understanding lines, each with who acts and a "why". Empty shows a calm sentence. */
export function LineList({ lines, detail, empty, label }: { lines: readonly (Line & { wouldChange?: string | null })[]; detail: ChannelDetail; empty: string; label: string }) {
  if (!lines.length) return <Text size="sm" c="dimmed" className="line-empty">{empty}</Text>;
  return <ul className="line-list" aria-label={label}>{lines.map((line, i) => <li key={`${i}:${line.text}`}>
    <span className="line-text">{line.text}</span>
    <span className="line-meta">
      {line.party && <span>{PARTY_LABELS[line.party]}</span>}
      {line.consequence && <span className="row-sep">{line.consequence}</span>}
      {line.wouldChange && <span className="row-sep">What would change it: {line.wouldChange}</span>}
      <WhyButton line={line} detail={detail} />
    </span>
  </li>)}</ul>;
}

/** What one update did: changed, stayed the same, conflicts, at most one question; Undo per change. */
export function EffectView({ effect, detail, onUndo, busy }: { effect: UpdateEffect; detail: ChannelDetail | null; onUndo?: (changeId: string) => void; busy?: boolean }) {
  const changes = effectChanges(effect.changeIds, detail?.changes ?? []);
  return <section className="effect" aria-label="What DAVE did with that">
    <Text className="effect-reply">{effect.reply}</Text>
    {effect.provisional && effect.interpreted && <Text size="sm" c="dimmed">DAVE's understanding is still provisional: few sources have been read.</Text>}
    {effect.changed.length > 0 && <EffectList title="Changed" items={effect.changed} />}
    {effect.unchanged.length > 0 && <EffectList title="Stayed the same" items={effect.unchanged} />}
    {effect.conflicts.length > 0 && <div><Text size="sm" fw={600}>Conflicts</Text><ul className="effect-list">{effect.conflicts.map(c => <li key={c.text}>{c.text}<span className="why-detail">{c.why}</span></li>)}</ul></div>}
    {effect.question && <Alert color="gray" title="One question" className="effect-question">{effect.question}</Alert>}
    {changes.length > 0 && onUndo && <details className="quiet-details"><summary>Undo a change ({changes.length})</summary>
      <ul className="effect-list">{changes.map(c => <li key={c.id} className="effect-change">
        <span className={c.undone ? "is-undone" : undefined}>{c.summary}</span>
        {c.undone ? <Text size="xs" c="dimmed" component="span">Undone</Text>
          : c.undoable && <Button size="xs" variant="subtle" color="dark" leftSection={<Undo2 size={14} aria-hidden="true" />} disabled={busy} onClick={() => onUndo(c.id)}>Undo</Button>}
      </li>)}</ul>
    </details>}
  </section>;
}
function EffectList({ title, items }: { title: string; items: string[] }) {
  return <div><Text size="sm" fw={600}>{title}</Text><ul className="effect-list">{items.map(i => <li key={i}>{i}</li>)}</ul></div>;
}

/** A panel section with a heading; quiet and consistent across channel views. */
export function Section({ id, title, note, actions, children, tone }: { id: string; title: string; note?: ReactNode; actions?: ReactNode; children: ReactNode; tone?: "quiet" }) {
  return <section className={`app-panel channel-section${tone === "quiet" ? " is-quiet" : ""}`} aria-labelledby={id}>
    <header className="channel-section-head"><div><h2 id={id}>{title}</h2>{note && <Text size="sm" c="dimmed">{note}</Text>}</div>{actions && <Group gap="xs">{actions}</Group>}</header>
    <div className="panel-body">{children}</div>
  </section>;
}

/** Runs one write at a time, with an error line. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const run = async <T,>(fn: () => Promise<T>): Promise<T | null> => {
    if (busy) return null;
    setBusy(true); setError("");
    try { return await fn(); }
    catch (e) { setError(errorText(e)); return null; }
    finally { setBusy(false); }
  };
  return { busy, error, setError, run };
}
