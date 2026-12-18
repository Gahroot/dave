import { useEffect, useMemo, useState, type KeyboardEvent } from "react";
import { Alert, Button, Checkbox, Group, Menu, Modal, NativeSelect, Stack, Text, TextInput } from "@mantine/core";
import { Archive, ArchiveRestore, ArrowDown, ArrowUp, CalendarClock, Ellipsis, FolderInput, Pause, Pin, PinOff, Play, Plus, RefreshCw } from "lucide-react";
import { STAGES, type ChannelCard, type PortfolioHome } from "../../../channels/types.ts";
import { channelsApi } from "../../channels-api.ts";
import { portfolioChanged, usePortfolio } from "../../channels-store.tsx";
import { acceptanceLine, applyOrder, checkLine, filterCards, filtersActive, groupsOf, moveInOrder, needsLine, ownerOrder, recedes, rowState, shortDate, stageLine, STAGE_LABELS } from "../../channels-model.ts";
import { channelLink, homeLink, type HomeFilters } from "../../navigation.ts";
import { CARD_CHECK } from "../../status.ts";
import { StatusIcon } from "../../components/Status.tsx";
import { EmptyState, PageHeader } from "../../components/WorkspacePrimitives.tsx";
import { DaveLoading } from "../../atmosphere/DaveStates.tsx";
import { CreateChannelModal } from "./ChannelForms.tsx";
import { PauseModal } from "./PauseModal.tsx";
import { Briefing } from "./Briefing.tsx";
import { TellDave } from "../channel/TellDave.tsx";
import { errorText } from "../channel/parts.tsx";

/** Home: the owner's channels in their order. Quiet rows recede; rows DAVE could not check say so. */
export function HomeView({ filters }: { filters: HomeFilters }) {
  const portfolio = usePortfolio();
  const [creating, setCreating] = useState(false);
  const [pausing, setPausing] = useState<{ id: string; name: string } | null>(null);
  const [grouping, setGrouping] = useState<ChannelCard | null>(null);
  const [archiving, setArchiving] = useState<ChannelCard | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const home = portfolio.home;

  if (!home) return <Stack gap="md">
    <PageHeader title="Portfolio" />
    {portfolio.error ? <Alert color="red" title="Your channels did not load" role="alert">{portfolio.error} <Button size="xs" variant="default" onClick={() => void portfolio.reload()}>Try again</Button></Alert>
      : <DaveLoading line="Laying out your portfolio…" rows={4} />}
  </Stack>;

  if (home.firstRun) return <Stack gap="md">
    <PageHeader title="Portfolio" />
    <FirstRun onCreate={() => setCreating(true)} />
    <CreateChannelModal opened={creating} onClose={() => setCreating(false)} />
  </Stack>;

  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true); setError("");
    try { await fn(); portfolioChanged(); }
    catch (e) { setError(errorText(e)); }
    finally { setBusy(false); }
  };
  const move = async (id: string, delta: -1 | 1) => {
    const ids = moveInOrder(home.cards, id, delta);
    if (!ids || busy) return;
    const before = home;
    portfolio.set({ ...home, cards: applyOrder(home.cards, ids) });
    setBusy(true); setError("");
    try { portfolio.set(await channelsApi.order(ids)); }
    catch (e) { portfolio.set(before); setError(errorText(e)); }
    finally { setBusy(false); }
    window.requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-row="${id}"] .channel-row-name`)?.focus());
  };
  const groups = groupsOf(home.cards, home.groups);

  return <Stack gap="md" className="home">
    <PageHeader title="Portfolio" actions={<Group gap="xs">
      <Button variant="subtle" color="dark" leftSection={<RefreshCw size={16} aria-hidden="true" />} loading={portfolio.loading} onClick={() => void portfolio.reload()}>Refresh</Button>
      <Button leftSection={<Plus size={16} aria-hidden="true" />} onClick={() => setCreating(true)}>New channel</Button>
    </Group>} />
    <HomeFilterBar filters={filters} groups={groups} archivedCount={home.archivedCount} />
    {error && <Alert color="red" role="alert" withCloseButton onClose={() => setError("")}>{error}</Alert>}
    {filters.archived ? <ArchivedList home={home} onRestore={id => void act(() => channelsApi.patch(id, { state: "active" }))} busy={busy} />
      : <PortfolioTable home={home} filters={filters} busy={busy} onMove={(id, d) => void move(id, d)}
        onPin={c => void act(() => channelsApi.patch(c.channel.id, { pinned: !c.channel.pinned }))}
        onPause={c => setPausing({ id: c.channel.id, name: c.channel.name })}
        onResume={c => void act(() => channelsApi.patch(c.channel.id, { state: "active" }))}
        onGroup={setGrouping} onArchive={setArchiving} />}
    {!filters.archived && <>
      <Briefing cards={home.cards} groups={groups} />
      <details className="app-panel panel-disclosure">
        <summary>Tell DAVE about any channel</summary>
        <div className="panel-disclosure-body"><TellDave channelId={null} compact /></div>
      </details>
    </>}
    <CreateChannelModal opened={creating} onClose={() => setCreating(false)} groups={groups} />
    <PauseModal channel={pausing} onClose={() => setPausing(null)} />
    <GroupModal card={grouping} groups={groups} onClose={() => setGrouping(null)} />
    <Modal opened={!!archiving} onClose={() => setArchiving(null)} title={archiving ? `Archive ${archiving.channel.name}?` : "Archive"} centered>
      <Stack gap="sm">
        <Text size="sm">It leaves your portfolio. Its history, sources and decisions stay, and you can restore it any time from Archived.</Text>
        <Group justify="flex-end"><Button variant="default" onClick={() => setArchiving(null)}>Keep it</Button>
          <Button loading={busy} onClick={() => { const c = archiving; setArchiving(null); if (c) void act(() => channelsApi.patch(c.channel.id, { state: "archived" })); }}>Archive</Button></Group>
      </Stack>
    </Modal>
  </Stack>;
}

function FirstRun({ onCreate }: { onCreate: () => void }) {
  return <section className="app-panel first-run">
    <EmptyState mood="happy" title="Start with one engagement" action={<Button leftSection={<Plus size={16} aria-hidden="true" />} onClick={onCreate}>Create your first channel</Button>}>
      A channel is one engagement or product you choose to follow. Name it, then pick the code, documents and meetings that belong. DAVE never adds channels on its own.
    </EmptyState>
    <ol className="first-run-steps">
      <li><strong>Name it</strong> the way you say it out loud.</li>
      <li><strong>Choose its context</strong>: projects, the contract or proposal, meetings. Leave the rest for later.</li>
      <li><strong>Tell DAVE where things stand</strong>, in your own words.</li>
    </ol>
  </section>;
}

function HomeFilterBar({ filters, groups, archivedCount }: { filters: HomeFilters; groups: readonly string[]; archivedCount: number }) {
  const go = (patch: Partial<HomeFilters>) => { window.location.hash = homeLink({ ...filters, ...patch }); };
  if (filters.archived) return <nav className="workspace-filter" aria-label="Portfolio view"><a href={homeLink({ ...filters, archived: false })}>Portfolio</a><a href={homeLink({ archived: true })} aria-current="true">Archived</a></nav>;
  return <div className="home-filters" role="group" aria-label="Narrow the portfolio">
    {groups.length > 0 && <NativeSelect aria-label="Group" size="sm" value={filters.group ?? ""} onChange={e => go({ group: e.currentTarget.value || null })} data={[{ value: "", label: "All groups" }, ...groups.map(g => ({ value: g, label: g }))]} />}
    <NativeSelect aria-label="Stage" size="sm" value={filters.stage ?? ""} onChange={e => go({ stage: (e.currentTarget.value || null) as HomeFilters["stage"] })} data={[{ value: "", label: "Any stage" }, ...STAGES.map(s => ({ value: s, label: STAGE_LABELS[s] }))]} />
    <Checkbox label="Needs me" checked={filters.needsMe} onChange={e => go({ needsMe: e.currentTarget.checked })} />
    <Checkbox label="Upcoming dates" checked={filters.upcoming} onChange={e => go({ upcoming: e.currentTarget.checked })} />
    <Checkbox label="Waiting on client" checked={filters.waitingOnClient} onChange={e => go({ waitingOnClient: e.currentTarget.checked })} />
    {filtersActive(filters) && <a href={homeLink()} className="home-filters-clear">Show all</a>}
    {archivedCount > 0 && <a href={homeLink({ archived: true })} className="home-filters-archived">Archived</a>}
  </div>;
}

type RowHandlers = { busy: boolean; onMove: (id: string, d: -1 | 1) => void; onPin: (c: ChannelCard) => void; onPause: (c: ChannelCard) => void; onResume: (c: ChannelCard) => void; onGroup: (c: ChannelCard) => void; onArchive: (c: ChannelCard) => void };

function PortfolioTable({ home, filters, ...h }: { home: PortfolioHome; filters: HomeFilters } & RowHandlers) {
  const ordered = useMemo(() => ownerOrder(home.cards), [home.cards]);
  const shown = useMemo(() => filterCards(ordered, filters, new Date()), [ordered, filters]);
  const canMove = !filtersActive(filters);
  if (!shown.length) return <div className="app-panel"><EmptyState title="Nothing matches">No channel fits this view. <a href={homeLink()}>Show all channels</a>.</EmptyState></div>;
  return <div className="app-panel portfolio-wrap">
    <table className="portfolio">
      <caption className="visually-hidden">Your channels, in your order{canMove ? ". Alt plus arrow keys move a channel." : ""}</caption>
      <thead><tr><th scope="col">Channel</th><th scope="col">Current direction</th><th scope="col">Where things stand</th><th scope="col">What needs me</th><th scope="col"><span className="visually-hidden">Actions</span></th></tr></thead>
      <tbody>{shown.map(card => <Row key={card.channel.id} card={card} first={!moveInOrder(ordered, card.channel.id, -1)} last={!moveInOrder(ordered, card.channel.id, 1)} canMove={canMove} {...h} />)}</tbody>
    </table>
    {!canMove && <Text size="xs" c="dimmed" className="portfolio-note">Clear the filters to reorder.</Text>}
  </div>;
}

function Row({ card, first, last, canMove, busy, onMove, onPin, onPause, onResume, onGroup, onArchive }: { card: ChannelCard; first: boolean; last: boolean; canMove: boolean } & RowHandlers) {
  const c = card.channel;
  const state = rowState(card);
  const check = checkLine(card);
  const accept = acceptanceLine(card.acceptance);
  const stage = stageLine(card);
  const onKey = (e: KeyboardEvent) => {
    if (!canMove || !e.altKey || (e.key !== "ArrowUp" && e.key !== "ArrowDown")) return;
    e.preventDefault(); onMove(c.id, e.key === "ArrowUp" ? -1 : 1);
  };
  const progress = card.acceptance && card.acceptance.agreed > 0 ? card.acceptance.verified / card.acceptance.agreed : null;
  return <tr data-row={c.id} data-state={state} data-recede={recedes(card) || undefined} onKeyDown={onKey}>
    <th scope="row" className="portfolio-name">
      <a className="channel-row-name" href={channelLink(c.id)}>{c.name}</a>
      <span className="row-sub">
        {c.pinned && <span className="portfolio-tag"><Pin size={12} aria-hidden="true" />Pinned</span>}
        {c.state === "paused" && <span className="portfolio-tag"><Pause size={12} aria-hidden="true" />Paused</span>}
        {c.client && c.client !== c.name && <span>{c.client}</span>}
        {stage && <span className={c.client ? "row-sep" : undefined}>{stage}</span>}
        {c.group && <span className="row-sep">{c.group}</span>}
      </span>
    </th>
    <td>{card.objective ?? <span className="portfolio-empty">Not set yet</span>}</td>
    <td>
      {card.standing && <div>{card.standing}</div>}
      {accept && accept !== card.standing && <div className="portfolio-accept">{progress !== null && <span className="accept-bar" aria-hidden="true"><span style={{ width: `${Math.round(progress * 100)}%` }} /></span>}{accept}</div>}
      {check && <div className="portfolio-check" data-check={card.check}><StatusIcon spec={CARD_CHECK[card.check]} size={14} />{check}</div>}
      {!card.standing && !accept && !check && <span className="portfolio-empty">Nothing recorded yet</span>}
    </td>
    <td>
      <div className={card.needsMe ? "portfolio-needs" : "portfolio-calm"}>{needsLine(card)}</div>
      {card.nextDate && <div className="row-sub portfolio-date"><CalendarClock size={12} aria-hidden="true" />{shortDate(card.nextDate.at)}: {card.nextDate.text}</div>}
      {card.changedSinceViewed && <div className="row-sub">Changed since you last looked</div>}
    </td>
    <td className="portfolio-actions">
      <Group gap={2} wrap="nowrap">
        {canMove && <>
          <Button variant="subtle" color="dark" size="compact-sm" aria-label={`Move ${c.name} up`} disabled={busy || first} onClick={() => onMove(c.id, -1)}><ArrowUp size={16} aria-hidden="true" /></Button>
          <Button variant="subtle" color="dark" size="compact-sm" aria-label={`Move ${c.name} down`} disabled={busy || last} onClick={() => onMove(c.id, 1)}><ArrowDown size={16} aria-hidden="true" /></Button>
        </>}
        <Menu position="bottom-end" withinPortal>
          <Menu.Target><Button variant="subtle" color="dark" size="compact-sm" aria-label={`More for ${c.name}`}><Ellipsis size={16} aria-hidden="true" /></Button></Menu.Target>
          <Menu.Dropdown>
            <Menu.Item leftSection={c.pinned ? <PinOff size={14} /> : <Pin size={14} />} onClick={() => onPin(card)}>{c.pinned ? "Unpin" : "Pin to top"}</Menu.Item>
            <Menu.Item leftSection={<FolderInput size={14} />} onClick={() => onGroup(card)}>{c.group ? "Change group" : "Put in a group"}</Menu.Item>
            {c.state === "paused" ? <Menu.Item leftSection={<Play size={14} />} onClick={() => onResume(card)}>Resume</Menu.Item>
              : <Menu.Item leftSection={<Pause size={14} />} onClick={() => onPause(card)}>Pause…</Menu.Item>}
            <Menu.Item leftSection={<Archive size={14} />} onClick={() => onArchive(card)}>Archive…</Menu.Item>
          </Menu.Dropdown>
        </Menu>
      </Group>
    </td>
  </tr>;
}

function GroupModal({ card, groups, onClose }: { card: ChannelCard | null; groups: readonly string[]; onClose: () => void }) {
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  useEffect(() => { setValue(card?.channel.group ?? ""); setError(""); }, [card]);
  const save = async () => {
    if (!card) return;
    setBusy(true); setError("");
    try { await channelsApi.patch(card.channel.id, { group: value.trim() || null }); portfolioChanged(); onClose(); }
    catch (e) { setError(errorText(e)); }
    finally { setBusy(false); }
  };
  return <Modal opened={!!card} onClose={onClose} title={card ? `Group for ${card.channel.name}` : "Group"} centered>
    <form onSubmit={e => { e.preventDefault(); void save(); }}><Stack gap="sm">
      <TextInput label="Group" description="Leave empty for no group." list="home-groups" value={value} onChange={e => setValue(e.currentTarget.value)} maxLength={80} data-autofocus />
      <datalist id="home-groups">{groups.map(g => <option key={g} value={g} />)}</datalist>
      {error && <Alert color="red" role="alert">{error}</Alert>}
      <Group justify="flex-end"><Button variant="default" onClick={onClose}>Cancel</Button><Button type="submit" loading={busy}>Save</Button></Group>
    </Stack></form>
  </Modal>;
}

/** Archived channels for reference and restore. */
function ArchivedList({ home, onRestore, busy }: { home: PortfolioHome; onRestore: (id: string) => void; busy: boolean }) {
  const [cards, setCards] = useState<ChannelCard[] | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    const ac = new AbortController();
    channelsApi.home(ac.signal, { archived: true })
      .then(h => setCards(h.cards.filter(c => c.channel.state === "archived")))
      .catch(e => { if (!ac.signal.aborted) setError(errorText(e)); });
    return () => ac.abort();
  }, [home]);
  if (error) return <Alert color="red" role="alert">{error}</Alert>;
  if (!cards) return <DaveLoading line="Finding archived channels…" rows={2} />;
  if (!cards.length) return <div className="app-panel"><EmptyState title={home.archivedCount ? `${home.archivedCount} archived` : "Nothing archived"}>
    {home.archivedCount ? "This DAVE server counts archived channels but does not list them yet." : "Archived channels appear here for reference and restore."}</EmptyState></div>;
  return <ul className="app-panel archived-list">{cards.map(c => <li key={c.channel.id}>
    <a href={channelLink(c.channel.id)}><strong>{c.channel.name}</strong></a>
    <span className="row-sub">{c.channel.client && <span>{c.channel.client}</span>}{c.channel.archivedAt && <span className="row-sep">Archived {shortDate(c.channel.archivedAt)}</span>}</span>
    <Button size="xs" variant="default" leftSection={<ArchiveRestore size={14} aria-hidden="true" />} disabled={busy} onClick={() => onRestore(c.channel.id)}>Restore</Button>
  </li>)}</ul>;
}
