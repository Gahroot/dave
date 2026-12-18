import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ActionIcon, Alert, Button, Collapse, Group, Menu, Modal, MultiSelect, Popover, Stack, TagsInput, Text, TextInput, Textarea, Tooltip } from "@mantine/core";
import { AlertTriangle, ArrowUp, BookmarkPlus, CalendarClock, Check, ChevronDown, ChevronRight, CircleHelp, Copy, Cpu, Download, ExternalLink, FileDown, FileText, Folder, FolderOpen, Gavel, GitCompareArrows, Handshake, HeartHandshake, Lightbulb, type LucideIcon, MoreHorizontal, Paperclip, Pin, Play, Plus, Repeat, RotateCcw, ScrollText, SlidersHorizontal, Sparkles, Square, Target, Trash2, UserRound, Video, X } from "lucide-react";
import { ASK_MODES, type AskCollection, type AskCoverage, type AskFacets, type AskFilter, type AskFinding, type AskLibraryStatus, type AskMessage, type AskMode, type AskScope, type AskSource, type AskThread, type AskThreadSummary } from "../../../ask/types.ts";
import { askApi, type AskUploaded, type ExportedFile, type ExportFormat } from "../../ask-api.ts";
import { EXPORT_LABEL, exportIntent, filterKey, formatCoverage, formatScopeSummary, groupSources, isEmptyFilter, isFathomUrl, libraryProgress, meetingDay, normalizeFilter, searchingLine, titleFrom } from "../../ask-model.ts";
import { relative } from "../../format.ts";
import { libraryLink } from "../../navigation.ts";
import { AskMarkdown, SourceCard, useSmoothText } from "./AskMarkdown.tsx";
import { PeoplePicker } from "./PeoplePicker.tsx";
import { MeetingPicker } from "./MeetingPicker.tsx";
import { Avatar, DaveBuddy } from "./Atmosphere.tsx";
import { useModelChoice } from "../../components/ModelSelect.tsx";
import "./ask.css";

type Draft = { text: string; sources: AskSource[]; coverage: AskCoverage | null };
type NameDialog = { title: string; label: string; value: string; submit: (value: string) => Promise<void> } | null;
/** A file saved for an answer (by its menu, or because the question asked for one). */
type Saved = { file: ExportedFile | null; busy: ExportFormat | null; error: string | null };
const MODE_ICON: Record<AskMode, LucideIcon> = { auto: Sparkles, synthesis: Sparkles, timeline: CalendarClock, decisions: Gavel, commitments: Handshake, questions: CircleHelp, relationship: HeartHandshake, themes: Repeat, prep: Target };
const FORMATS: readonly { id: ExportFormat; label: string; hint: string }[] = [
  { id: "pdf", label: "PDF", hint: "Ready to send" },
  { id: "docx", label: "Word document", hint: "Editable .docx" },
  { id: "md", label: "Markdown", hint: "Plain text .md" },
];
/** Starters on an empty chat: three in view, the rest one click away. */
const STARTERS: readonly AskMode[] = ["prep", "commitments", "synthesis"];
const AFTERGLOW_MS = 3500;
const errorText = (e: unknown) => e instanceof Error ? e.message : "Something went wrong. Retry when ready.";

export function AskView({ threadId }: { threadId: string | null }) {
  const [status, setStatus] = useState<AskLibraryStatus | null>(null);
  const [facets, setFacets] = useState<AskFacets | null>(null);
  const [threads, setThreads] = useState<AskThreadSummary[]>([]);
  const [collections, setCollections] = useState<AskCollection[]>([]);
  const [findings, setFindings] = useState<AskFinding[]>([]);
  const [thread, setThread] = useState<AskThread | null>(null);
  const [messages, setMessages] = useState<AskMessage[]>([]);
  const [filter, setFilter] = useState<AskFilter>({});
  const [names, setNames] = useState<ReadonlyMap<string, string>>(() => new Map());
  const [draft, setDraft] = useState<Draft | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [nameDialog, setNameDialog] = useState<NameDialog>(null);
  const [openFinding, setOpenFinding] = useState<AskFinding | null>(null);
  const [fresh, setFresh] = useState<ReadonlySet<string>>(() => new Set());
  const [savedFindings, setSavedFindings] = useState<ReadonlySet<string>>(() => new Set());
  const [files, setFiles] = useState<ReadonlyMap<string, Saved>>(() => new Map());
  const [newFinding, setNewFinding] = useState<string | null>(null);
  const nameMeetings = useCallback((f: AskFilter) => {
    if (!f.recordingIds?.length) return;
    askApi.scope({ recordingIds: f.recordingIds }).then(s => setNames(n => { const next = new Map(n); for (const m of s.meetings) next.set(m.recordingId, m.title); return next; })).catch(() => {});
  }, []);
  const markFresh = useCallback((...ids: string[]) => setFresh(f => new Set([...f, ...ids])), []);
  const abort = useRef<AbortController | null>(null);
  const streamingThread = useRef<string | null>(null);
  const composerRef = useRef<HTMLTextAreaElement>(null);

  const reloadLists = useCallback(() => {
    askApi.threads().then(r => setThreads(r.threads)).catch(() => {});
    askApi.collections().then(r => setCollections(r.collections)).catch(() => {});
    askApi.findings().then(r => setFindings(r.findings)).catch(() => {});
    askApi.facets().then(setFacets).catch(() => {});
  }, []);
  useEffect(() => { reloadLists(); }, [reloadLists]);

  useEffect(() => {
    let timer: number | undefined; const ctl = new AbortController();
    const poll = () => {
      window.clearTimeout(timer);
      if (document.visibilityState !== "visible") return;
      askApi.status(ctl.signal).then(setStatus).catch(() => {}).finally(() => { if (!ctl.signal.aborted) timer = window.setTimeout(poll, 30_000); });
    };
    poll();
    document.addEventListener("visibilitychange", poll);
    return () => { ctl.abort(); window.clearTimeout(timer); document.removeEventListener("visibilitychange", poll); };
  }, []);

  // The open chat's id, read by the URL effect without re-running it each time the chat object changes.
  const openThreadId = useRef<string | null>(null);
  useEffect(() => { openThreadId.current = thread?.id ?? null; }, [thread]);
  useEffect(() => {
    if (!threadId) { if (!streamingThread.current) { setThread(null); setMessages([]); setDraft(null); } return; }
    if (openThreadId.current === threadId) return;
    const ctl = new AbortController();
    askApi.thread(threadId, ctl.signal).then(t => { setThread(t); setMessages(t.messages); setFilter(t.filter); setDraft(null); setError(null); nameMeetings(t.filter); })
      .catch(e => { if (!ctl.signal.aborted) setError(errorText(e)); });
    return () => ctl.abort();
  }, [threadId]);
  useEffect(() => () => abort.current?.abort(), []);

  const exportMessage = useCallback(async (message: AskMessage, format: ExportFormat) => {
    setFiles(m => new Map(m).set(message.id, { file: m.get(message.id)?.file ?? null, busy: format, error: null }));
    try {
      const file = await askApi.exportDocument({ kind: "message", id: message.id, format });
      setFiles(m => new Map(m).set(message.id, { file, busy: null, error: null }));
    } catch (e) {
      setFiles(m => new Map(m).set(message.id, { file: m.get(message.id)?.file ?? null, busy: null, error: errorText(e) }));
    }
  }, []);

  const send = useCallback(async (text: string, mode: AskMode, reconcile: boolean, sendFilter: AskFilter, attachments: readonly AskUploaded[] = []) => {
    const question = text.trim();
    if (!question || abort.current) return;
    setError(null);
    const intent = exportIntent(question);
    // "Turn this into a PDF": save the last answer as a file; no new question for the model.
    const last = [...messages].reverse().find(m => m.role === "assistant" && m.status === "complete" && m.content);
    if (intent?.convertOnly && last && !last.id.startsWith("local-") && attachments.length === 0) {
      markFresh(last.id);
      void exportMessage(last, intent.format);
      document.getElementById(`ask-msg-${last.id}`)?.scrollIntoView({ behavior: "smooth", block: "end" });
      return;
    }
    const ctl = new AbortController(); abort.current = ctl;
    const now = new Date().toISOString();
    const optimistic: AskMessage = { id: `local-${now}`, threadId: thread?.id ?? "", role: "user", content: question, mode, filter: sendFilter, sources: fileChips(attachments), coverage: null, invalidRefs: [], reconciled: reconcile, status: "complete", error: null, createdAt: now, elapsedMs: null };
    setMessages(m => [...m, optimistic]); markFresh(optimistic.id);
    setDraft({ text: "", sources: [], coverage: null });
    let tid = thread?.id ?? null;
    try {
      if (!tid) {
        const created = await askApi.createThread({ title: titleFrom(question), filter: normalizeFilter(sendFilter) });
        tid = created.id; streamingThread.current = tid;
        setThread(created);
        window.location.hash = libraryLink("ask", { thread: tid });
      }
      streamingThread.current = tid;
      let finished = false;
      await askApi.send(tid, { text: question, mode, filter: normalizeFilter(sendFilter), reconcile, ...(attachments.length ? { attachments: attachments.map(a => a.id) } : {}) }, ev => {
        if (ev.type === "start") { markFresh(ev.userMessage.id); setMessages(m => m.map(x => x.id === optimistic.id ? ev.userMessage : x)); setDraft({ text: "", sources: ev.sources, coverage: ev.coverage }); }
        else if (ev.type === "delta") setDraft(d => d ? { ...d, text: d.text + ev.text } : { text: ev.text, sources: [], coverage: null });
        else if (ev.type === "done") {
          finished = true; markFresh(ev.message.id); setMessages(m => [...m, ev.message]); setDraft(null);
          // "Write a partner memo … as a PDF": the answer is the document; save it straight away.
          if (intent && ev.message.status === "complete" && ev.message.content) void exportMessage(ev.message, intent.format);
        }
        else { finished = true; const failed = ev.message ?? { ...optimistic, id: `local-error-${Date.now()}`, role: "assistant" as const, content: "", status: "error" as const, error: ev.error }; markFresh(failed.id); setMessages(m => [...m, failed]); setDraft(null); }
      }, ctl.signal);
      if (!finished) { setDraft(null); setError("The answer stopped before it finished. Retry when ready."); }
    } catch (e) {
      setDraft(null);
      if (!ctl.signal.aborted) setError(errorText(e));
    } finally {
      abort.current = null; streamingThread.current = null;
      askApi.threads().then(r => setThreads(r.threads)).catch(() => {});
    }
  }, [thread, messages, markFresh, exportMessage]);

  const stop = () => {
    const tid = streamingThread.current ?? thread?.id;
    const ctl = abort.current;
    if (!tid) { ctl?.abort(); return; }
    void askApi.cancel(tid).catch(() => ctl?.abort());
    window.setTimeout(() => { if (abort.current === ctl) ctl?.abort(); }, 5000);
  };
  const questionBefore = (assistant: AskMessage) => [...messages.slice(0, messages.indexOf(assistant))].reverse().find(m => m.role === "user");
  const retry = (assistant: AskMessage) => { const q = questionBefore(assistant); if (q) void send(q.content, q.mode, assistant.reconciled, q.filter); };
  const saveFinding = (assistant: AskMessage) => {
    setNameDialog({ title: "Save finding", label: "Title", value: titleFrom(questionBefore(assistant)?.content ?? thread?.title ?? "Finding"), submit: async title => {
      const f = await askApi.createFinding({ title, body: assistant.content, messageId: assistant.id });
      setFindings(fs => [f, ...fs]); setSavedFindings(s => new Set([...s, assistant.id])); setNewFinding(f.id);
    } });
  };
  const newChat = () => { abort.current?.abort(); setThread(null); setMessages([]); setDraft(null); setFilter({}); window.location.hash = libraryLink("ask"); window.setTimeout(() => composerRef.current?.focus(), 0); };
  const saveCollection = () => setNameDialog({ title: "Save as collection", label: "Name", value: "", submit: async name => {
    const c = await askApi.createCollection({ name, filter: normalizeFilter(filter) }); setCollections(cs => [c, ...cs]); askApi.facets().then(setFacets).catch(() => {});
  } });

  const empty = !messages.length && !draft;
  const notice = !status ? null : !status.connected ? "Fathom is not connected, so there are no meetings to ask about yet." : !status.openAIConnected ? "ChatGPT is not connected, so DAVE can't answer yet." : null;

  return <div className="ask-page">
    <AskRail newFindingId={newFinding} threads={threads} activeId={thread?.id ?? null} collections={collections} findings={findings} status={status}
      onNew={newChat}
      onRenameThread={t => setNameDialog({ title: "Rename chat", label: "Title", value: t.title, submit: async title => { const s = await askApi.updateThread(t.id, { title }); setThreads(ts => ts.map(x => x.id === t.id ? s : x)); } })}
      onPinThread={t => void askApi.updateThread(t.id, { pinned: !t.pinned }).then(s => setThreads(ts => ts.map(x => x.id === t.id ? s : x))).catch(e => setError(errorText(e)))}
      onDeleteThread={t => void askApi.deleteThread(t.id).then(() => { setThreads(ts => ts.filter(x => x.id !== t.id)); if (t.id === thread?.id) newChat(); }).catch(e => setError(errorText(e)))}
      onExportThread={(t, format) => void askApi.exportDocument({ kind: "thread", id: t.id, format }).then(file => setFiles(m => new Map(m).set(`thread:${t.id}`, { file, busy: null, error: null }))).catch(e => setError(errorText(e)))}
      threadFile={thread ? files.get(`thread:${thread.id}`)?.file ?? null : null}
      onApplyCollection={c => setFilter({ collectionIds: [c.id] })}
      onRenameCollection={c => setNameDialog({ title: "Rename collection", label: "Name", value: c.name, submit: async name => { const n = await askApi.updateCollection(c.id, { name }); setCollections(cs => cs.map(x => x.id === c.id ? n : x)); } })}
      onDeleteCollection={c => void askApi.deleteCollection(c.id).then(() => setCollections(cs => cs.filter(x => x.id !== c.id))).catch(e => setError(errorText(e)))}
      onOpenFinding={setOpenFinding}
      onDeleteFinding={f => void askApi.deleteFinding(f.id).then(() => setFindings(fs => fs.filter(x => x.id !== f.id))).catch(e => setError(errorText(e)))} />
    <section className="ask-main" data-empty={empty || undefined} aria-label="Conversation">
      {empty ? <EmptyHero /> : <Conversation messages={messages} draft={draft} fresh={fresh} savedFindings={savedFindings} files={files} onRetry={retry} onSaveFinding={saveFinding} onExport={exportMessage} />}
      <div className="ask-dock">
        {notice && <div className="ask-notice" role="status"><AlertTriangle size={14} aria-hidden="true" /> {notice} <a href="#settings">Open Settings</a></div>}
        {error && <div className="ask-notice ask-notice-error" role="alert"><AlertTriangle size={14} aria-hidden="true" /> {error}<ActionIcon size="sm" variant="subtle" color="gray" aria-label="Dismiss" onClick={() => setError(null)}><X size={12} aria-hidden="true" /></ActionIcon></div>}
        <Composer inputRef={composerRef} streaming={draft !== null} filter={filter} facets={facets} names={names}
          onNamed={(key, name) => setNames(n => new Map(n).set(key, name))}
          onFilter={setFilter} onSaveCollection={saveCollection} onStop={stop}
          onSend={(text, mode, reconcile, attachments) => void send(text, mode, reconcile, filter, attachments)} />
        {empty && <Starters onPick={(mode, prompt) => void send(prompt, mode, false, filter)} />}
      </div>
    </section>
    <NameModal dialog={nameDialog} onClose={() => setNameDialog(null)} />
    <Modal opened={!!openFinding} onClose={() => setOpenFinding(null)} title={openFinding?.title ?? "Finding"} size="lg">
      {openFinding && <Stack gap="sm">
        <AskMarkdown text={openFinding.body} sources={openFinding.sources} />
        <SourcesList sources={openFinding.sources} defaultOpen />
        <FindingExport finding={openFinding} />
      </Stack>}
    </Modal>
  </div>;
}

/* ------------------------------------------------------------------ Empty chat */

function EmptyHero() {
  return <div className="ask-hero">
    <DaveBuddy mood="happy" size={88} settleMs={4000} label="DAVE, ready to dig through your meetings" />
    <h2>Ask about your meetings</h2>
    <p>Trace an answer back to the conversation, then save it as a PDF or Word file.</p>
  </div>;
}

function Starters({ onPick }: { onPick: (mode: AskMode, prompt: string) => void }) {
  const shown = ASK_MODES.filter(m => STARTERS.includes(m.id));
  const rest = ASK_MODES.filter(m => !STARTERS.includes(m.id));
  return <div className="ask-starters" aria-label="Examples">
    {shown.map(m => { const Icon = MODE_ICON[m.id]; return <button type="button" key={m.id} className="ask-starter" onClick={() => onPick(m.id, m.prompt)}><Icon size={14} aria-hidden="true" />{m.prompt.replace(/[.?]$/, "")}</button>; })}
    <Menu position="bottom-end" withinPortal>
      <Menu.Target><button type="button" className="ask-starter ask-starter-more" aria-label="More examples" title="More examples"><ChevronDown size={14} aria-hidden="true" /></button></Menu.Target>
      <Menu.Dropdown>{rest.map(m => { const Icon = MODE_ICON[m.id]; return <Menu.Item key={m.id} leftSection={<Icon size={14} aria-hidden="true" />} onClick={() => onPick(m.id, m.prompt)}>{m.prompt}</Menu.Item>; })}</Menu.Dropdown>
    </Menu>
  </div>;
}

/* ------------------------------------------------------------------ Composer */

type ComposerProps = {
  inputRef: React.RefObject<HTMLTextAreaElement | null>; streaming: boolean; filter: AskFilter; facets: AskFacets | null; names: ReadonlyMap<string, string>;
  onNamed: (key: string, name: string) => void; onFilter: (f: AskFilter) => void; onSaveCollection: () => void;
  onSend: (text: string, mode: AskMode, reconcile: boolean, attachments: AskUploaded[]) => void; onStop: () => void;
};

type Attachment = { key: string; name: string; state: "uploading" | "ready" | "error"; file: AskUploaded | null; error: string | null };
/** The file chips a user turn shows (and stores): one per attached file. */
function fileChips(files: readonly AskUploaded[]): AskSource[] {
  return files.map((f, i) => ({ ref: `F${i + 1}`, recordingId: "", meetingTitle: f.name, meetingAt: "", atSeconds: 0, time: f.kind, speaker: null, excerpt: "", kind: "file" as const, url: null, documentId: f.id }));
}
const MAX_FILES = 8;

/** One card: what you're asking about (chips), the question, and one slim row of tools. Nothing wraps or pushes the chat away. */
function Composer(p: ComposerProps) {
  const [text, setText] = useState("");
  const [mode, setMode] = useState<AskMode>("auto");
  const [reconcile, setReconcile] = useState(false);
  const [files, setFiles] = useState<Attachment[]>([]);
  const [dragging, setDragging] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const seq = useRef(0);
  const ready = files.filter(f => f.state === "ready" && f.file).map(f => f.file!);
  const uploading = files.some(f => f.state === "uploading");
  const canSend = !p.streaming && !uploading && (!!text.trim() || ready.length > 0);
  const addFiles = (list: FileList | readonly File[] | null | undefined) => {
    const picked = [...(list ?? [])].slice(0, Math.max(0, MAX_FILES - files.length));
    for (const file of picked) {
      const key = `f${++seq.current}`;
      setFiles(fs => [...fs, { key, name: file.name || "file", state: "uploading", file: null, error: null }]);
      askApi.upload(file).then(
        up => setFiles(fs => fs.map(f => f.key === key ? { ...f, state: "ready", file: up, name: up.name } : f)),
        e => setFiles(fs => fs.map(f => f.key === key ? { ...f, state: "error", error: e instanceof Error ? e.message.replace(/ \(\d+\)$/, "") : "Upload failed." } : f)));
    }
  };
  const submit = () => {
    if (!canSend) return;
    const question = text.trim() || (ready.length === 1 ? "What matters in this file? Connect it to my meetings where it's relevant." : "What matters in these files? Connect them to my meetings where it's relevant.");
    p.onSend(question, mode, reconcile, ready); setText(""); setMode("auto"); setFiles([]);
  };
  const set = (patch: Partial<AskFilter>) => p.onFilter({ ...p.filter, ...patch });
  const chips = filterChips(p.filter, p.facets, p.names);
  const people = p.filter.participants ?? [];
  const otherFilters = chips.filter(c => c.field !== "participants" && c.field !== "recordingIds").length;
  const meeting = p.filter.recordingIds?.length === 1 ? p.filter.recordingIds[0]! : null;
  const [meetingOpen, setMeetingOpen] = useState(false);
  const modeInfo = ASK_MODES.find(m => m.id === mode);
  const ModeIcon = MODE_ICON[mode];
  return <form className="ask-composer" data-dragging={dragging || undefined} onSubmit={e => { e.preventDefault(); submit(); }}
    onDragOver={e => { if (e.dataTransfer.types.includes("Files")) { e.preventDefault(); setDragging(true); } }}
    onDragLeave={e => { if (e.currentTarget === e.target) setDragging(false); }}
    onDrop={e => { if (e.dataTransfer.files.length) { e.preventDefault(); setDragging(false); addFiles(e.dataTransfer.files); } }}>
    {files.length > 0 && <div className="ask-chips ask-attachments" aria-label="Attached files">
      {files.map(f => <span key={f.key} className="ask-chip ask-attachment" data-state={f.state} title={f.error ?? undefined}>
        {f.state === "uploading" ? <span className="ask-searching-dots" aria-hidden="true"><i /><i /><i /></span> : f.state === "error" ? <AlertTriangle size={12} aria-hidden="true" /> : <FileText size={12} aria-hidden="true" />}
        <span>{f.name}{f.state === "error" ? `: ${f.error}` : f.state === "uploading" ? " (adding…)" : ""}</span>
        <button type="button" aria-label={`Remove ${f.name}`} onClick={() => setFiles(fs => fs.filter(x => x.key !== f.key))}><X size={11} aria-hidden="true" /></button>
      </span>)}
    </div>}
    {chips.length > 0 && <div className="ask-chips" aria-label="Asking about">
      {chips.map(c => <span key={`${c.field}:${c.value}`} className="ask-chip" data-field={c.field}>
        {c.field === "participants" ? <Avatar name={c.label} seed={c.value} size={16} /> : <c.icon size={12} aria-hidden="true" />}
        <span>{c.label}</span>
        <button type="button" aria-label={`Remove ${c.label}`} onClick={() => p.onFilter(removeChip(p.filter, c))}><X size={11} aria-hidden="true" /></button>
      </span>)}
      {chips.length > 1 && <button type="button" className="ask-chip-clear" onClick={() => p.onFilter({})}>Clear</button>}
    </div>}
    <Textarea ref={p.inputRef} variant="unstyled" className="ask-input" aria-label="Ask about your meetings" aria-describedby="ask-privacy-note"
      placeholder={meeting ? "Ask about this meeting…" : people.length ? "Ask about your meetings with them…" : "Ask anything about your meetings…"} autosize minRows={1} maxRows={9} value={text}
      onChange={e => setText(e.currentTarget.value)}
      onPaste={e => { if (e.clipboardData.files.length) { e.preventDefault(); addFiles(e.clipboardData.files); } }}
      onKeyDown={e => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); submit(); } }} />
    <div className="ask-composer-foot">
      <div className="ask-tools" role="group" aria-label="Answer settings">
        <Tooltip label="Attach files: PDF, Word, text or images. You can also drop or paste them." withArrow>
          <button type="button" className="ask-tool ask-tool-icon" aria-label="Attach files" disabled={files.length >= MAX_FILES} onClick={() => fileInput.current?.click()}><Paperclip size={14} aria-hidden="true" /></button>
        </Tooltip>
        <input ref={fileInput} type="file" multiple hidden accept=".pdf,.docx,.txt,.md,.csv,.html,.htm,.rtf,image/*" onChange={e => { addFiles(e.currentTarget.files); e.currentTarget.value = ""; }} />
        <Popover position="top-start" width={420} shadow="md" withinPortal trapFocus>
          <Popover.Target><button type="button" className="ask-tool" data-on={people.length > 0 || undefined}><UserRound size={14} aria-hidden="true" />{people.length ? `With ${people.length === 1 ? (p.names.get(people[0]!) ?? people[0]) : `${people.length} people`}` : "Meetings with…"}</button></Popover.Target>
          <Popover.Dropdown><PeoplePicker autoFocus value={people} onChange={participants => set({ participants })} onNamed={p.onNamed} /></Popover.Dropdown>
        </Popover>
        <Popover position="top-start" width={460} shadow="md" withinPortal trapFocus opened={meetingOpen} onChange={setMeetingOpen}>
          <Popover.Target><button type="button" className="ask-tool" data-on={meeting !== null || undefined} onClick={() => setMeetingOpen(o => !o)} title={meeting ? p.names.get(meeting) ?? "One meeting" : "Ask about one meeting"}><Video size={14} aria-hidden="true" />{meeting ? "1 meeting" : "Meeting…"}</button></Popover.Target>
          <Popover.Dropdown><MeetingPicker selected={meeting} onPick={m => { p.onNamed(m.recordingId, m.title); set({ recordingIds: [m.recordingId] }); setMeetingOpen(false); }} onClear={() => { set({ recordingIds: [] }); setMeetingOpen(false); }} /></Popover.Dropdown>
        </Popover>
        <Popover position="top-start" width={460} shadow="md" withinPortal trapFocus>
          <Popover.Target><button type="button" className="ask-tool" data-on={otherFilters > 0 || undefined}><SlidersHorizontal size={14} aria-hidden="true" />Filters{otherFilters ? `, ${otherFilters}` : ""}</button></Popover.Target>
          <Popover.Dropdown><FilterPanel filter={p.filter} facets={p.facets} onChange={p.onFilter} onSave={p.onSaveCollection} /></Popover.Dropdown>
        </Popover>
        <Menu position="top-start" withinPortal>
          <Menu.Target><button type="button" className="ask-tool" data-on={mode !== "auto" || undefined} aria-label={`Answer style: ${modeInfo?.label ?? "Auto"}`}><ModeIcon size={14} aria-hidden="true" />{modeInfo?.label ?? "Auto"}<ChevronDown size={12} aria-hidden="true" /></button></Menu.Target>
          <Menu.Dropdown>
            <Menu.Label>Answer style</Menu.Label>
            <Menu.Item leftSection={<Sparkles size={14} aria-hidden="true" />} onClick={() => setMode("auto")}>Auto: DAVE picks</Menu.Item>
            {ASK_MODES.map(m => { const Icon = MODE_ICON[m.id]; return <Menu.Item key={m.id} leftSection={<Icon size={14} aria-hidden="true" />} rightSection={mode === m.id ? <Check size={12} aria-hidden="true" /> : null} onClick={() => setMode(m.id)}>{m.label}</Menu.Item>; })}
          </Menu.Dropdown>
        </Menu>
        <ModelTool />
        <Tooltip label="Also compare with DAVE's project records (read-only)" withArrow>
          <button type="button" className="ask-tool" aria-pressed={reconcile} data-on={reconcile || undefined} onClick={() => setReconcile(r => !r)}><GitCompareArrows size={14} aria-hidden="true" />Delivery</button>
        </Tooltip>
        <ScopeTool filter={p.filter} />
      </div>
      {p.streaming
        ? <ActionIcon type="button" size={36} radius="xl" color="dark" aria-label="Stop answering" title="Stop" onClick={p.onStop}><Square size={13} fill="currentColor" aria-hidden="true" /></ActionIcon>
        : <ActionIcon type="submit" size={36} radius="xl" aria-label="Send" title={uploading ? "Adding files…" : "Send (Enter)"} disabled={!canSend}><ArrowUp size={18} aria-hidden="true" /></ActionIcon>}
    </div>
    <p className="visually-hidden" id="ask-privacy-note">Enter sends, Shift+Enter adds a line. Only the matching meeting excerpts, and text from files you attach, are sent to your ChatGPT connection.</p>
  </form>;
}

/** Which ChatGPT model answers. Saved for Ask meetings only. */
function ModelTool() {
  const { models, value, choose, busy, error } = useModelChoice("ask");
  const current = models.find(m => m.id === value);
  return <Menu position="top-start" withinPortal>
    {/* Short name only, so the row keeps room for the scope chip; the full name is in the label, tooltip and menu. */}
    <Menu.Target><button type="button" className="ask-tool" disabled={busy || !value} aria-label={`Model: ${current?.label ?? "loading"}`} title={error ?? `Model: ${current?.label ?? "loading"}`}><Cpu size={14} aria-hidden="true" />{current?.label.split(" ").pop() ?? "Model"}</button></Menu.Target>
    <Menu.Dropdown>
      <Menu.Label>Model for answers</Menu.Label>
      {models.map(m => <Menu.Item key={m.id} rightSection={value === m.id ? <Check size={12} aria-hidden="true" /> : null} onClick={() => void choose(m.id)}>{m.label}</Menu.Item>)}
    </Menu.Dropdown>
  </Menu>;
}

type Chip = { field: keyof AskFilter; value: string; label: string; icon: LucideIcon };
function filterChips(f: AskFilter, facets: AskFacets | null, names: ReadonlyMap<string, string>): Chip[] {
  const out: Chip[] = [];
  for (const v of f.participants ?? []) out.push({ field: "participants", value: v, label: names.get(v) ?? facets?.participants.find(x => x.email === v)?.name ?? v, icon: UserRound });
  for (const v of f.companies ?? []) out.push({ field: "companies", value: v, label: v, icon: Folder });
  for (const v of f.projectIds ?? []) out.push({ field: "projectIds", value: v, label: facets?.projects.find(x => x.id === v)?.name ?? "Project", icon: Target });
  for (const v of f.topics ?? []) out.push({ field: "topics", value: v, label: `“${v}”`, icon: ScrollText });
  for (const v of f.recordingIds ?? []) out.push({ field: "recordingIds", value: v, label: names.get(v) ?? "One meeting", icon: Video });
  for (const v of f.collectionIds ?? []) out.push({ field: "collectionIds", value: v, label: facets?.collections.find(x => x.id === v)?.name ?? "Collection", icon: BookmarkPlus });
  if (f.from) out.push({ field: "from", value: f.from, label: `From ${meetingDay(f.from)}`, icon: CalendarClock });
  if (f.to) out.push({ field: "to", value: f.to, label: `Until ${meetingDay(f.to)}`, icon: CalendarClock });
  return out;
}
function removeChip(f: AskFilter, c: Chip): AskFilter {
  if (c.field === "from" || c.field === "to") return { ...f, [c.field]: null };
  const list = (f[c.field] as string[] | undefined) ?? [];
  return { ...f, [c.field]: list.filter(v => v !== c.value) };
}

/** "42 meetings": what the next answer can see. Opens the list. */
function ScopeTool({ filter }: { filter: AskFilter }) {
  const [scope, setScope] = useState<AskScope | null>(null);
  const key = filterKey(filter);
  useEffect(() => {
    const ctl = new AbortController();
    const timer = window.setTimeout(() => { askApi.scope(JSON.parse(key) as AskFilter, ctl.signal).then(setScope).catch(() => { if (!ctl.signal.aborted) setScope(null); }); }, 250);
    return () => { window.clearTimeout(timer); ctl.abort(); };
  }, [key]);
  if (!scope) return null;
  return <Popover position="top-end" width={420} shadow="md" withinPortal>
    <Popover.Target><button type="button" className="ask-tool ask-tool-scope" title={formatScopeSummary({ total: scope.total, from: scope.from, to: scope.to, waiting: scope.total - scope.searchable })}>
      {scope.total} meeting{scope.total === 1 ? "" : "s"}</button></Popover.Target>
    <Popover.Dropdown>
      <Text size="xs" c="dimmed" mb={6}>{formatScopeSummary({ total: scope.total, from: scope.from, to: scope.to, waiting: scope.total - scope.searchable })}</Text>
      <ul className="ask-scope-list">{scope.meetings.map(m => <li key={m.recordingId}><span>{m.title}</span><span className="ask-muted">{meetingDay(m.at)}{m.searchable ? "" : ", waiting"}</span>{isFathomUrl(m.url) && <a href={m.url} target="_blank" rel="noopener noreferrer" aria-label={`Open ${m.title} in Fathom`}><ExternalLink size={12} aria-hidden="true" /></a>}</li>)}
        {scope.total > scope.meetings.length && <li className="ask-muted">…and {scope.total - scope.meetings.length} more</li>}</ul>
    </Popover.Dropdown>
  </Popover>;
}

function FilterPanel({ filter, facets, onChange, onSave }: { filter: AskFilter; facets: AskFacets | null; onChange: (f: AskFilter) => void; onSave: () => void }) {
  const set = (patch: Partial<AskFilter>) => onChange({ ...filter, ...patch });
  const opt = (data: { value: string; label: string }[], selected: string[] | undefined) => {
    const known = new Set(data.map(d => d.value));
    return [...data, ...(selected ?? []).filter(v => !known.has(v)).map(v => ({ value: v, label: v }))];
  };
  return <Stack gap="xs">
    <MultiSelect label="Company" placeholder="Any company" searchable clearable comboboxProps={{ withinPortal: false }} value={filter.companies ?? []} onChange={v => set({ companies: v })} data={opt(facets?.companies.map(c => ({ value: c.name, label: `${c.name} (${c.meetings})` })) ?? [], filter.companies)} />
    <MultiSelect label="Project" placeholder="Any project" searchable clearable comboboxProps={{ withinPortal: false }} value={filter.projectIds ?? []} onChange={v => set({ projectIds: v })} data={opt(facets?.projects.map(c => ({ value: c.id, label: `${c.name} (${c.meetings})` })) ?? [], filter.projectIds)} />
    <TagsInput label="Topic" placeholder="Type a topic, press Enter" clearable value={filter.topics ?? []} onChange={v => set({ topics: v })} />
    <Group grow gap="xs">
      <TextInput type="date" label="From" value={filter.from ?? ""} onChange={e => set({ from: e.currentTarget.value || null })} />
      <TextInput type="date" label="Until" value={filter.to ?? ""} onChange={e => set({ to: e.currentTarget.value || null })} />
    </Group>
    {(facets?.collections.length ?? 0) > 0 && <MultiSelect label="Collection" placeholder="Any collection" clearable comboboxProps={{ withinPortal: false }} value={filter.collectionIds ?? []} onChange={v => set({ collectionIds: v })} data={opt(facets?.collections.map(c => ({ value: c.id, label: `${c.name} (${c.meetings})` })) ?? [], filter.collectionIds)} />}
    <Group justify="space-between" mt={4}>
      <Button size="xs" variant="subtle" color="gray" leftSection={<X size={12} aria-hidden="true" />} disabled={isEmptyFilter(filter)} onClick={() => onChange({})}>Clear all</Button>
      <Button size="xs" variant="light" leftSection={<BookmarkPlus size={12} aria-hidden="true" />} disabled={isEmptyFilter(filter)} onClick={onSave}>Save as collection</Button>
    </Group>
  </Stack>;
}

/* ------------------------------------------------------------------ Conversation */

type ConversationProps = { messages: AskMessage[]; draft: Draft | null; fresh: ReadonlySet<string>; savedFindings: ReadonlySet<string>; files: ReadonlyMap<string, Saved>;
  onRetry: (m: AskMessage) => void; onSaveFinding: (m: AskMessage) => void; onExport: (m: AskMessage, f: ExportFormat) => void };
function Conversation({ messages, draft, fresh, savedFindings, files, onRetry, onSaveFinding, onExport }: ConversationProps) {
  const ref = useRef<HTMLDivElement>(null);
  const near = useRef(true);
  useEffect(() => { const el = ref.current; if (el && near.current) el.scrollTop = el.scrollHeight; });
  const lastAssistant = [...messages].reverse().find(m => m.role === "assistant")?.id;
  return <div className="ask-scroll" ref={ref} onScroll={e => { const el = e.currentTarget; near.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80; }}>
    <div className="ask-thread" aria-live="polite">
      {messages.map(m => <MessageRow key={m.id} message={m} enter={fresh.has(m.id)} afterglow={!draft && fresh.has(m.id) && m.id === lastAssistant} savedFinding={savedFindings.has(m.id)} saved={files.get(m.id) ?? null} onRetry={onRetry} onSaveFinding={onSaveFinding} onExport={onExport} />)}
      {draft && <DraftRow draft={draft} />}
    </div>
  </div>;
}

function DraftRow({ draft }: { draft: Draft }) {
  const text = useSmoothText(draft.text, true);
  return <div className="ask-turn ask-enter">
    <DaveBuddy mood={text ? "speaking" : "thinking"} size={32} label="" className="ask-turn-avatar" />
    <div className="ask-msg ask-msg-assistant">{text ? <AskMarkdown text={text} sources={draft.sources} streaming />
      : <div className="ask-searching" role="status"><span className="ask-searching-dots" aria-hidden="true"><i /><i /><i /></span><span className="ask-searching-text">{searchingLine(draft.coverage)}</span></div>}
    </div>
  </div>;
}

type RowProps = { message: AskMessage; enter: boolean; afterglow: boolean; savedFinding: boolean; saved: Saved | null; onRetry: (m: AskMessage) => void; onSaveFinding: (m: AskMessage) => void; onExport: (m: AskMessage, f: ExportFormat) => void };
const MessageRow = memo(function MessageRow({ message, enter, afterglow, savedFinding, saved, onRetry, onSaveFinding, onExport }: RowProps) {
  const [copied, setCopied] = useState(false);
  const [details, setDetails] = useState(false);
  if (message.role === "user") {
    const shared = message.sources.filter(s => s.kind === "file");
    return <div id={`ask-msg-${message.id}`} className={`ask-msg ask-msg-user${enter ? " ask-enter" : ""}`}>
      {shared.length > 0 && <span className="ask-msg-files">{shared.map(s => <span key={s.ref} className="ask-file-chip"><FileText size={12} aria-hidden="true" />{s.meetingTitle}</span>)}</span>}
      {message.content}</div>;
  }
  const failed = message.status === "error";
  const meetings = new Set(message.sources.map(s => s.recordingId).filter(Boolean)).size;
  const sharedFiles = new Set(message.sources.filter(s => s.kind === "file").map(s => s.documentId ?? s.meetingTitle)).size;
  return <div id={`ask-msg-${message.id}`} className={`ask-turn${enter ? " ask-enter" : ""}`}>
    <DaveBuddy mood={failed ? "oops" : afterglow ? "happy" : "idle"} size={32} label="" className="ask-turn-avatar" still={!afterglow} {...(afterglow ? { settleMs: AFTERGLOW_MS } : {})} />
    <div className="ask-msg ask-msg-assistant">
      {message.content && <AskMarkdown text={message.content} sources={message.sources} />}
      {failed && <Alert color="red" variant="light" title="No answer">{message.error ?? "The answer failed."}</Alert>}
      {message.status === "cancelled" && <Text size="xs" c="dimmed">Stopped.</Text>}
      {saved && <ExportCard saved={saved} />}
      <div className="ask-msg-actions">
        {message.sources.length > 0 && <button type="button" className="ask-action" aria-expanded={details} onClick={() => setDetails(d => !d)}>
          {details ? <ChevronDown size={12} aria-hidden="true" /> : <ChevronRight size={12} aria-hidden="true" />}{message.sources.length} source{message.sources.length === 1 ? "" : "s"}, {meetings} meeting{meetings === 1 ? "" : "s"}{sharedFiles ? `, ${sharedFiles} file${sharedFiles === 1 ? "" : "s"}` : ""}</button>}
        {message.content && <button type="button" className="ask-action" onClick={() => void navigator.clipboard.writeText(message.content).then(() => { setCopied(true); window.setTimeout(() => setCopied(false), 1500); })}>
          {copied ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}{copied ? "Copied" : "Copy"}</button>}
        {message.status === "complete" && message.content && <>
          <ExportMenu busy={saved?.busy ?? null} onPick={f => onExport(message, f)} />
          {savedFinding ? <span className="ask-saved" role="status"><Check size={12} aria-hidden="true" /> Saved to findings</span>
            : <button type="button" className="ask-action" onClick={() => onSaveFinding(message)}><BookmarkPlus size={12} aria-hidden="true" />Save finding</button>}
        </>}
        {message.status !== "complete" && <button type="button" className="ask-action" onClick={() => onRetry(message)}><RotateCcw size={12} aria-hidden="true" />Retry</button>}
      </div>
      {message.invalidRefs.length > 0 && <Text size="xs" c="orange.9" className="ask-warning"><AlertTriangle size={12} aria-hidden="true" /> Removed {message.invalidRefs.length} citation{message.invalidRefs.length === 1 ? "" : "s"} that matched no source.</Text>}
      <Collapse in={details}>
        {message.coverage && <div className="ask-coverage"><span>{formatCoverage(message.coverage)}{message.reconciled ? ", compared with delivery records" : ""}</span>{message.coverage.notes.map((n, i) => <span key={i}>{n}</span>)}</div>}
        {message.sources.length > 0 && <SourcesList sources={message.sources} defaultOpen bare />}
      </Collapse>
    </div>
  </div>;
});

function ExportMenu({ busy, onPick, label = "Export" }: { busy: ExportFormat | null; onPick: (f: ExportFormat) => void; label?: string }) {
  return <Menu position="bottom-start" withinPortal>
    <Menu.Target><button type="button" className="ask-action" aria-busy={busy !== null}><FileDown size={12} aria-hidden="true" />{busy ? `Saving ${EXPORT_LABEL[busy]}…` : label}</button></Menu.Target>
    <Menu.Dropdown>
      <Menu.Label>Save as a file to send</Menu.Label>
      {FORMATS.map(f => <Menu.Item key={f.id} leftSection={<FileText size={14} aria-hidden="true" />} onClick={() => onPick(f.id)}>
        <span className="ask-format">{f.label}<small>{f.hint}</small></span></Menu.Item>)}
    </Menu.Dropdown>
  </Menu>;
}

/** The saved file, with Open and Show in Finder. Files land in Downloads. */
function ExportCard({ saved }: { saved: Saved }) {
  const [err, setErr] = useState<string | null>(null);
  if (saved.error) return <div className="ask-file ask-file-error" role="alert"><AlertTriangle size={14} aria-hidden="true" /> Could not save the file: {saved.error}</div>;
  if (!saved.file) return saved.busy ? <div className="ask-file" role="status"><span className="ask-searching-dots" aria-hidden="true"><i /><i /><i /></span> Making your {EXPORT_LABEL[saved.busy]}…</div> : null;
  const f = saved.file;
  const open = (reveal: boolean) => { setErr(null); askApi.openExport(f.name, reveal).catch(e => setErr(errorText(e))); };
  return <div className="ask-file" role="status">
    <span className="ask-file-icon" data-format={f.format} aria-hidden="true">{f.format === "md" ? "MD" : f.format === "docx" ? "W" : "PDF"}</span>
    <span className="ask-file-name"><strong>{f.name}</strong><small>Saved to Downloads, {Math.max(1, Math.round(f.bytes / 1024))} KB</small></span>
    <Button size="compact-sm" variant="light" leftSection={<Download size={13} aria-hidden="true" />} onClick={() => open(false)}>Open</Button>
    <Button size="compact-sm" variant="subtle" color="gray" leftSection={<FolderOpen size={13} aria-hidden="true" />} onClick={() => open(true)}>Show in Finder</Button>
    {err && <Text size="xs" c="red">{err}</Text>}
  </div>;
}

function FindingExport({ finding }: { finding: AskFinding }) {
  const [saved, setSaved] = useState<Saved | null>(null);
  return <div className="ask-finding-export">
    <ExportMenu label="Export finding" busy={saved?.busy ?? null} onPick={format => {
      setSaved({ file: null, busy: format, error: null });
      askApi.exportDocument({ kind: "finding", id: finding.id, format }).then(file => setSaved({ file, busy: null, error: null }), e => setSaved({ file: null, busy: null, error: errorText(e) }));
    }} />
    {saved && <ExportCard saved={saved} />}
  </div>;
}

/** Sources as a small timeline: one stop per meeting (oldest first), its excerpts in recording order. */
function SourcesList({ sources, defaultOpen = false, bare = false }: { sources: AskSource[]; defaultOpen?: boolean; bare?: boolean }) {
  const [open, setOpen] = useState(defaultOpen);
  const groups = useMemo(() => groupSources(sources), [sources]);
  const list = <ol className="ask-timeline">{groups.map(g => <li key={g.recordingId} className="ask-timeline-stop">
    <span className="ask-timeline-dot" aria-hidden="true" />
    <Text size="sm" fw={650}>{g.meetingTitle} <span className="ask-muted">· {g.recordingId.startsWith("file:") ? "shared file" : meetingDay(g.meetingAt) || "DAVE records"}</span></Text>
    <ul>{g.sources.map(s => <li key={s.ref} className="ask-timeline-quote"><span className="ask-cite ask-cite-static" aria-label={`Source ${s.ref}`}>{s.ref.slice(1)}</span>
      <span className="ask-timeline-who">{s.speaker && <Avatar name={s.speaker} size={18} />}<span className="ask-muted">{s.time}{s.speaker ? `, ${s.speaker}` : ""}</span>
        {isFathomUrl(s.url) && <a href={s.url} target="_blank" rel="noopener noreferrer" className="ask-play" aria-label={`Play ${s.ref} in Fathom`}><Play size={10} aria-hidden="true" /></a>}</span>
      <span className="ask-timeline-text">{s.excerpt}</span></li>)}</ul>
  </li>)}</ol>;
  if (bare) return <div className="ask-sources">{list}</div>;
  return <div className="ask-sources">
    <button type="button" className="ask-sources-toggle" aria-expanded={open} onClick={() => setOpen(o => !o)}>{open ? <ChevronDown size={12} aria-hidden="true" /> : <ChevronRight size={12} aria-hidden="true" />} <ScrollText size={12} aria-hidden="true" /> Sources ({sources.length} from {groups.length} meeting{groups.length === 1 ? "" : "s"})</button>
    <Collapse in={open}>{list}</Collapse>
  </div>;
}
export { SourceCard };

/* ------------------------------------------------------------------ Rail */

function NameModal({ dialog, onClose }: { dialog: NameDialog; onClose: () => void }) {
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { setValue(dialog?.value ?? ""); setErr(null); }, [dialog]);
  return <Modal opened={!!dialog} onClose={onClose} title={dialog?.title ?? ""}>
    <form onSubmit={e => { e.preventDefault(); if (!dialog || !value.trim()) return; setBusy(true); dialog.submit(value.trim()).then(onClose, (x: unknown) => setErr(errorText(x))).finally(() => setBusy(false)); }}>
      <Stack gap="sm"><TextInput label={dialog?.label} value={value} onChange={e => setValue(e.currentTarget.value)} data-autofocus maxLength={200} error={err} />
        <Group justify="flex-end"><Button variant="default" onClick={onClose}>Cancel</Button><Button type="submit" loading={busy} disabled={!value.trim()}>Save</Button></Group></Stack>
    </form>
  </Modal>;
}

type RailProps = {
  newFindingId: string | null; threads: AskThreadSummary[]; activeId: string | null; collections: AskCollection[]; findings: AskFinding[]; status: AskLibraryStatus | null;
  threadFile: ExportedFile | null;
  onNew: () => void; onRenameThread: (t: AskThreadSummary) => void; onPinThread: (t: AskThreadSummary) => void; onDeleteThread: (t: AskThreadSummary) => void; onExportThread: (t: AskThreadSummary, f: ExportFormat) => void;
  onApplyCollection: (c: AskCollection) => void; onRenameCollection: (c: AskCollection) => void; onDeleteCollection: (c: AskCollection) => void;
  onOpenFinding: (f: AskFinding) => void; onDeleteFinding: (f: AskFinding) => void;
};
function AskRail(p: RailProps) {
  const sorted = useMemo(() => [...p.threads].sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt.localeCompare(a.updatedAt)), [p.threads]);
  const [more, setMore] = useState(false);
  const progress = p.status ? libraryProgress(p.status) : null;
  return <aside className="ask-rail" aria-label="Chats, collections and findings">
    <Button className="ask-new" variant="light" leftSection={<Plus size={14} aria-hidden="true" />} onClick={p.onNew} fullWidth>New chat</Button>
    <div className="ask-rail-scroll">
      <div className="ask-rail-section">
        {!sorted.length && <Text size="xs" c="dimmed" px={8}>Your chats appear here.</Text>}
        {sorted.map(t => <div key={t.id} className="ask-rail-row" data-active={t.id === p.activeId || undefined}>
          <a href={libraryLink("ask", { thread: t.id })} className="ask-rail-link" aria-current={t.id === p.activeId ? "page" : undefined}>
            <span className="ask-rail-title">{t.pinned && <Pin size={11} aria-label="Pinned" />} {t.title || "Untitled chat"}</span>
          </a>
          <Menu position="bottom-end" withinPortal><Menu.Target><ActionIcon className="ask-rail-more" variant="subtle" color="gray" size="sm" aria-label={`Options for ${t.title}`}><MoreHorizontal size={14} aria-hidden="true" /></ActionIcon></Menu.Target>
            <Menu.Dropdown>
              <Menu.Item onClick={() => p.onRenameThread(t)}>Rename</Menu.Item>
              <Menu.Item onClick={() => p.onPinThread(t)}>{t.pinned ? "Unpin" : "Pin"}</Menu.Item>
              <Menu.Divider /><Menu.Label>Export whole chat</Menu.Label>
              {FORMATS.map(f => <Menu.Item key={f.id} leftSection={<FileDown size={14} aria-hidden="true" />} onClick={() => p.onExportThread(t, f.id)}>{f.label}</Menu.Item>)}
              <Menu.Divider />
              <Menu.Item color="red" onClick={() => p.onDeleteThread(t)}>Delete</Menu.Item>
            </Menu.Dropdown></Menu>
        </div>)}
        {p.threadFile && <ExportCard saved={{ file: p.threadFile, busy: null, error: null }} />}
      </div>
      {(p.collections.length > 0 || p.findings.length > 0) && <button type="button" className="ask-rail-toggle" aria-expanded={more} onClick={() => setMore(m => !m)}>
        {more ? <ChevronDown size={12} aria-hidden="true" /> : <ChevronRight size={12} aria-hidden="true" />} Saved, {p.collections.length} collection{p.collections.length === 1 ? "" : "s"}, {p.findings.length} finding{p.findings.length === 1 ? "" : "s"}</button>}
      <Collapse in={more}>
        {p.collections.length > 0 && <div className="ask-rail-section"><Text className="ask-rail-label">Collections</Text>
          {p.collections.map(c => <div key={c.id} className="ask-rail-row">
            <button type="button" className="ask-rail-link" onClick={() => p.onApplyCollection(c)}><span className="ask-rail-title"><Folder size={12} aria-hidden="true" /> {c.name}</span><span className="ask-rail-meta">{c.meetingCount}</span></button>
            <Menu position="bottom-end" withinPortal><Menu.Target><ActionIcon className="ask-rail-more" variant="subtle" color="gray" size="sm" aria-label={`Options for ${c.name}`}><MoreHorizontal size={14} aria-hidden="true" /></ActionIcon></Menu.Target>
              <Menu.Dropdown><Menu.Item onClick={() => p.onRenameCollection(c)}>Rename</Menu.Item><Menu.Item color="red" onClick={() => p.onDeleteCollection(c)}>Delete</Menu.Item></Menu.Dropdown></Menu>
          </div>)}
        </div>}
        {p.findings.length > 0 && <div className="ask-rail-section"><Text className="ask-rail-label">Findings</Text>
          {p.findings.map(f => <div key={f.id} className="ask-rail-row" data-new={f.id === p.newFindingId || undefined}>
            <button type="button" className="ask-rail-link" onClick={() => p.onOpenFinding(f)}><span className="ask-rail-title"><Lightbulb size={12} aria-hidden="true" /> {f.title}</span><span className="ask-rail-meta">{relative(f.updatedAt)}</span></button>
            <ActionIcon className="ask-rail-more" variant="subtle" color="gray" size="sm" aria-label={`Delete finding ${f.title}`} onClick={() => p.onDeleteFinding(f)}><Trash2 size={13} aria-hidden="true" /></ActionIcon>
          </div>)}
        </div>}
      </Collapse>
    </div>
    {progress && <div className="ask-library" data-tone={progress.tone} role="status">
      <span className="ask-library-led" aria-hidden="true" /><span>{progress.label}</span>
      {progress.value !== null && <span className="ask-library-bar" role="progressbar" aria-label="History backfill" aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress.value}><span style={{ width: `${progress.value}%` }} /></span>}
    </div>}
  </aside>;
}
