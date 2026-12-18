import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { Alert, Button, Group, Stack, Text, TextInput } from "@mantine/core";
import { FileText, Gavel, MessageSquare, NotebookPen, Search, Video } from "lucide-react";
import type { HistoryHit } from "../../../channels/types.ts";
import { libraryLink, type Route } from "../../navigation.ts";
import { channelsApi } from "../../channels-api.ts";
import { PageHeader, EmptyState } from "../../components/WorkspacePrimitives.tsx";
import { DaveLoading } from "../../atmosphere/DaveStates.tsx";
import { shortDate } from "../../channels-model.ts";

const MeetingsView = lazy(() => import("../MeetingsView.tsx").then(m => ({ default: m.MeetingsView })));
const AskView = lazy(() => import("../ask/AskView.tsx").then(m => ({ default: m.AskView })));

const HIT_ICON = { note: NotebookPen, item: MessageSquare, meeting: Video, document: FileText, decision: Gavel } as const;
const HIT_LABEL = { note: "Note", item: "Meeting item", meeting: "Meeting", document: "Document", decision: "Decision" } as const;

/** History search, meetings and Ask meetings in one place. Reading history never reactivates anything. */
export function LibraryView({ route }: { route: Route }) {
  const tabs = [
    { id: "search", label: "Search history", href: libraryLink("search", { q: route.q || null }) },
    { id: "meetings", label: "Meetings", href: libraryLink("meetings") },
    { id: "ask", label: "Ask meetings", href: libraryLink("ask") },
  ] as const;
  return <Stack gap="md">
    <PageHeader title="Library"><Text size="sm" c="dimmed">Everything DAVE has kept: notes, meetings, documents and decisions. Looking here changes nothing.</Text></PageHeader>
    <nav className="workspace-filter" aria-label="Library sections">{tabs.map(t => <a key={t.id} href={t.href} aria-current={route.section === t.id ? "true" : undefined}>{t.label}</a>)}</nav>
    {route.section === "search" && <HistorySearch initial={route.q} />}
    {route.section === "meetings" && <Suspense fallback={<DaveLoading line="Fetching your meetings…" />}><MeetingsView section={route.meetings} rec={route.rec} /></Suspense>}
    {route.section === "ask" && <Suspense fallback={<DaveLoading line="Opening Ask…" />}><AskView threadId={route.thread} /></Suspense>}
  </Stack>;
}

function HistorySearch({ initial }: { initial: string }) {
  const [q, setQ] = useState(initial);
  const [hits, setHits] = useState<HistoryHit[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const current = useRef<AbortController | null>(null);
  const run = async (query: string) => {
    const text = query.trim();
    if (!text) { setHits(null); return; }
    current.current?.abort();
    const ac = new AbortController(); current.current = ac;
    setBusy(true); setError("");
    try { const r = await channelsApi.history(text, ac.signal); if (!ac.signal.aborted) setHits(r.hits); }
    catch (e) { if (!ac.signal.aborted) setError(e instanceof Error ? e.message : "Search failed."); }
    finally { if (current.current === ac) setBusy(false); }
  };
  useEffect(() => { if (initial) void run(initial); return () => current.current?.abort(); }, [initial]);
  const submit = () => { window.history.replaceState(window.history.state, "", libraryLink("search", { q: q.trim() || null })); void run(q); };
  return <Stack gap="md">
    <form role="search" onSubmit={e => { e.preventDefault(); submit(); }}>
      <Group align="flex-end" wrap="nowrap">
        <TextInput className="grow" label="Search your history" placeholder="e.g. export totals, Jen, signed scope" value={q} onChange={e => setQ(e.currentTarget.value)} leftSection={<Search size={16} aria-hidden="true" />} />
        <Button type="submit" loading={busy}>Search</Button>
      </Group>
    </form>
    {error && <Alert color="red" title="Search did not finish" role="alert">{error}</Alert>}
    {hits && hits.length === 0 && <div className="app-panel"><EmptyState title="Nothing found">Try other words. Notes, meeting items, documents and decisions are all searched.</EmptyState></div>}
    {hits && hits.length > 0 && <ul className="app-panel history-hits" aria-label="Results">{hits.map(hit => {
      const Icon = HIT_ICON[hit.kind];
      const body = <><Icon size={16} aria-hidden="true" className="history-hit-icon" /><span className="history-hit-text">{hit.text}</span>
        <span className="row-sub"><span>{HIT_LABEL[hit.kind]}</span>{hit.projectName && <span className="row-sep">{hit.projectName}</span>}{hit.at && <span className="row-sep">{shortDate(hit.at)}</span>}</span></>;
      return <li key={`${hit.kind}:${hit.id}`} className="history-hit">{hit.link ? <a href={hit.link}>{body}</a> : <div>{body}</div>}</li>;
    })}</ul>}
  </Stack>;
}
