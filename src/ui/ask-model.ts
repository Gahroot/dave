import type { AskCoverage, AskFilter, AskLibraryStatus, AskSource, AskStreamEvent } from "../ask/types.ts";

/** Pure helpers for Ask meetings (no DOM, no React) so they can be tested in node. */

export type CiteSegment = { type: "text"; text: string } | { type: "cite"; refs: string[]; raw: string };

const REF = "E[1-9]\\d{0,3}(?:\\s*[–-]\\s*E[1-9]\\d{0,3})?";
const CITE = new RegExp(`\\[(${REF}(?:\\s*[,;]\\s*${REF})*)\\]`, "g");

/** "E3, E5–E7" → ["E3","E5","E6","E7"]; ranges are capped at 30 refs. */
export function expandRefs(group: string): string[] {
  const out: string[] = [];
  for (const part of group.split(/\s*[,;]\s*/)) {
    const range = /^E(\d+)\s*[–-]\s*E(\d+)$/.exec(part.trim());
    if (range) { const a = Number(range[1]), b = Number(range[2]); for (let i = a; i <= Math.min(b, a + 29); i++) out.push(`E${i}`); }
    else if (part.trim()) out.push(part.trim());
  }
  return [...new Set(out)];
}

/** Splits text into plain runs and citation groups like [E3] or [E3, E5]. [E0], [Ex] stay text. */
export function tokenizeCitations(text: string): CiteSegment[] {
  const out: CiteSegment[] = [];
  let last = 0;
  for (const m of text.matchAll(CITE)) {
    const at = m.index;
    if (at > last) out.push({ type: "text", text: text.slice(last, at) });
    out.push({ type: "cite", refs: expandRefs(m[1] ?? ""), raw: m[0] });
    last = at + m[0].length;
  }
  if (last < text.length) out.push({ type: "text", text: text.slice(last) });
  return out;
}

export type InlineToken = { type: "text" | "bold" | "italic" | "code"; text: string } | { type: "cite"; refs: string[]; raw: string };

/** Inline markdown: `code`, **bold**, *italic* / _italic_, and citations. Unmatched markers stay literal. */
export function parseInline(text: string): InlineToken[] {
  const out: InlineToken[] = [];
  const re = /`([^`\n]+)`|\*\*([^*\n]+)\*\*|\*([^*\n]+)\*|(?<![\w])_([^_\n]+)_(?![\w])/g;
  let last = 0;
  const pushText = (t: string) => { for (const s of tokenizeCitations(t)) out.push(s); };
  for (const m of text.matchAll(re)) {
    if (m.index > last) pushText(text.slice(last, m.index));
    if (m[1] !== undefined) out.push({ type: "code", text: m[1] });
    else if (m[2] !== undefined) out.push({ type: "bold", text: m[2] });
    else out.push({ type: "italic", text: m[3] ?? m[4] ?? "" });
    last = m.index + m[0].length;
  }
  if (last < text.length) pushText(text.slice(last));
  return out;
}

export type MdBlock =
  | { type: "heading"; level: 1 | 2 | 3 | 4; text: string }
  | { type: "paragraph"; text: string }
  | { type: "list"; ordered: boolean; items: string[] }
  | { type: "code"; text: string }
  | { type: "table"; header: string[]; rows: string[][] };

const BULLET = /^\s*[-*+]\s+(.*)$/;
const NUMBERED = /^\s*\d{1,3}[.)]\s+(.*)$/;

/** Splits markdown into blocks. Stable for prefixes: earlier blocks don't change as text streams in. */
const tableCells = (line: string): string[] => line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map(c => c.trim());
const isDivider = (cells: readonly string[]): boolean => cells.length > 0 && cells.every(c => /^:?-{2,}:?$/.test(c));

export function splitMarkdownBlocks(md: string): MdBlock[] {
  const blocks: MdBlock[] = [];
  const lines = md.replace(/\r\n?/g, "\n").split("\n");
  let para: string[] = [];
  let list: { ordered: boolean; items: string[] } | null = null;
  let code: string[] | null = null;
  const flush = () => {
    if (para.length) blocks.push({ type: "paragraph", text: para.join("\n") });
    if (list) blocks.push({ type: "list", ...list });
    para = []; list = null;
  };
  for (const line of lines) {
    if (code) {
      if (/^\s*```/.test(line)) { blocks.push({ type: "code", text: code.join("\n") }); code = null; }
      else code.push(line);
      continue;
    }
    if (/^\s*```/.test(line)) { flush(); code = []; continue; }
    if (!line.trim()) { flush(); continue; }
    // GitHub tables: "| a | b |" rows, the second being the "|---|" divider. Rows join the table above them.
    if (/^\s*\|.*\|\s*$/.test(line)) {
      const cells = tableCells(line);
      const prev = blocks.at(-1);
      if (!para.length && !list && prev?.type === "table") { if (!isDivider(cells)) prev.rows.push(cells); continue; }
      if (para.length === 1 && isDivider(cells) && /^\s*\|.*\|\s*$/.test(para[0]!)) { const header = tableCells(para[0]!); para = []; flush(); blocks.push({ type: "table", header, rows: [] }); continue; }
    }
    const h = /^(#{1,4})\s+(.*)$/.exec(line);
    if (h) { flush(); blocks.push({ type: "heading", level: (h[1] ?? "#").length as 1 | 2 | 3 | 4, text: (h[2] ?? "").trim() }); continue; }
    const b = BULLET.exec(line); const n = b ? null : NUMBERED.exec(line);
    const item = b?.[1] ?? n?.[1];
    if (item !== undefined) {
      const ordered = !!n;
      if (para.length || (list && list.ordered !== ordered)) flush();
      list ??= { ordered, items: [] };
      list.items.push(item);
      continue;
    }
    if (list && /^\s{2,}\S/.test(line)) { const i = list.items.length - 1; list.items[i] = `${list.items[i] ?? ""} ${line.trim()}`; continue; }
    if (list) flush();
    para.push(line);
  }
  if (code) blocks.push({ type: "code", text: code.join("\n") });
  flush();
  return blocks;
}

/** Incremental NDJSON reader: feed text chunks; complete lines are parsed, the partial tail is kept. */
export function createNdjsonParser(onEvent: (event: AskStreamEvent) => void, onBadLine: (line: string) => void = () => {}) {
  let buffer = "";
  const line = (raw: string) => {
    const text = raw.trim();
    if (!text) return;
    let value: unknown;
    try { value = JSON.parse(text); } catch { onBadLine(text); return; }
    if (isStreamEvent(value)) onEvent(value); else onBadLine(text);
  };
  return {
    push(chunk: string) {
      buffer += chunk;
      let nl = buffer.indexOf("\n");
      while (nl >= 0) { line(buffer.slice(0, nl)); buffer = buffer.slice(nl + 1); nl = buffer.indexOf("\n"); }
    },
    flush() { const rest = buffer; buffer = ""; line(rest); },
  };
}

function isStreamEvent(value: unknown): value is AskStreamEvent {
  if (!value || typeof value !== "object" || !("type" in value)) return false;
  const v = value as { type: unknown; text?: unknown; message?: unknown; error?: unknown; userMessage?: unknown };
  if (v.type === "delta") return typeof v.text === "string";
  if (v.type === "start") return !!v.userMessage && typeof v.userMessage === "object";
  if (v.type === "done") return !!v.message && typeof v.message === "object";
  if (v.type === "error") return typeof v.error === "string";
  return false;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "Mar 2025" from an ISO date or timestamp (UTC month, deterministic). */
export function monthYear(iso: string): string {
  const m = /^(\d{4})-(\d{2})/.exec(iso);
  if (!m) return "";
  return `${MONTHS[Number(m[2]) - 1] ?? ""} ${m[1]}`;
}
export function formatSpan(from: string | null, to: string | null): string | null {
  const a = from ? monthYear(from) : ""; const b = to ? monthYear(to) : "";
  if (!a && !b) return null;
  if (!a || !b || a === b) return a || b;
  return `${a} – ${b}`;
}
const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

/** "42 meetings · Mar 2025 – Nov 2026 · 3 waiting for transcripts" */
export function formatScopeSummary(input: { total: number; from: string | null; to: string | null; waiting: number }): string {
  const parts = [plural(input.total, "meeting")];
  const span = formatSpan(input.from, input.to);
  if (span) parts.push(span);
  if (input.waiting > 0) parts.push(`${input.waiting.toLocaleString("en-US")} waiting for ${input.waiting === 1 ? "a transcript" : "transcripts"}`);
  return parts.join(" · ");
}

/** "Used 8 of 40 meetings (38 searchable) · cited 5 · Mar 2025 – Nov 2026 · 2 pending · trimmed to fit" */
export function formatCoverage(c: AskCoverage): string {
  const parts = [`Used ${c.used} of ${plural(c.inScope, "meeting")} (${c.searchable} searchable)`, `cited ${c.cited}`];
  const span = formatSpan(c.from, c.to);
  if (span) parts.push(span);
  if (c.pending > 0) parts.push(`${c.pending} pending`);
  if (c.truncated) parts.push("some material trimmed to fit");
  return parts.join(" · ");
}

/** Only Fathom playback links are opened. */
export function isFathomUrl(url: string | null | undefined): url is string {
  if (!url) return false;
  try {
    const u = new URL(url);
    return u.protocol === "https:" && ["fathom.video", "fathom.ai"].some(h => u.hostname === h || u.hostname.endsWith(`.${h}`));
  } catch { return false; }
}

export type SourceGroup = { recordingId: string; meetingTitle: string; meetingAt: string; sources: AskSource[] };
/** Groups sources by meeting, meetings oldest first, sources by time in the recording. */
export function groupSources(sources: readonly AskSource[]): SourceGroup[] {
  const map = new Map<string, SourceGroup>();
  for (const s of sources) {
    // Shared files group by file; meetings by recording; DAVE records by their title.
    const key = s.kind === "file" ? `file:${s.documentId ?? s.meetingTitle}` : s.recordingId || `title:${s.meetingTitle}`;
    const g = map.get(key) ?? { recordingId: key, meetingTitle: s.meetingTitle, meetingAt: s.meetingAt, sources: [] };
    g.sources.push(s); map.set(key, g);
  }
  const groups = [...map.values()].sort((a, b) => a.meetingAt.localeCompare(b.meetingAt) || a.recordingId.localeCompare(b.recordingId));
  for (const g of groups) g.sources.sort((a, b) => a.atSeconds - b.atSeconds || a.ref.localeCompare(b.ref, "en", { numeric: true }));
  return groups;
}

/** Drops empty fields so filters compare and serialize stably. */
export function normalizeFilter(f: AskFilter): AskFilter {
  const out: AskFilter = {};
  const list = (v: string[] | undefined) => v && v.length ? [...new Set(v.map(s => s.trim()).filter(Boolean))].sort() : undefined;
  const keys = ["companies", "projectIds", "participants", "topics", "collectionIds", "recordingIds"] as const;
  for (const k of keys) { const v = list(f[k]); if (v?.length) out[k] = v; }
  if (f.from) out.from = f.from;
  if (f.to) out.to = f.to;
  return out;
}
export const filterKey = (f: AskFilter): string => JSON.stringify(normalizeFilter(f));
export const isEmptyFilter = (f: AskFilter): boolean => filterKey(f) === "{}";

/** Thread title from the first question. */
export function titleFrom(text: string, max = 80): string {
  const t = text.replace(/\s+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

/* ---- Atmosphere helpers (pure, deterministic) ---- */

/** "Jan de Vries" -> "JV", "ana@acme.com" -> "AN", "" -> "?". */
export function personInitials(name: string | null | undefined): string {
  const clean = (name ?? "").trim().replace(/@.*$/, "");
  const words = clean.split(/[\s._-]+/).filter(w => /[\p{L}\p{N}]/u.test(w));
  if (!words.length) return "?";
  const first = [...(words[0] ?? "")].find(c => /[\p{L}\p{N}]/u.test(c)) ?? "";
  if (words.length === 1) return [...(words[0] ?? "")].filter(c => /[\p{L}\p{N}]/u.test(c)).slice(0, 2).join("").toUpperCase() || "?";
  const last = [...(words[words.length - 1] ?? "")].find(c => /[\p{L}\p{N}]/u.test(c)) ?? "";
  return (first + last).toUpperCase();
}

/** Number of avatar colours (see .ask-avatar[data-hue] in ask.css; all pass 4.5:1 with white initials). */
export const AVATAR_HUES = 8;

/** Stable colour slot 0..AVATAR_HUES-1 for a person key (FNV-1a over the lowercased key). */
export function avatarHue(key: string | null | undefined): number {
  let h = 0x811c9dc5;
  for (const ch of (key ?? "").trim().toLowerCase()) { h ^= ch.codePointAt(0) ?? 0; h = Math.imul(h, 0x01000193) >>> 0; }
  return h % AVATAR_HUES;
}

/** Library line plus backfill progress from GET /api/ask/status. `value` is 0..100 only while backfilling. */
export function libraryProgress(s: AskLibraryStatus): { label: string; value: number | null; tone: "green" | "blue" | "amber" } {
  const n = (v: number) => v.toLocaleString("en-US");
  if (s.backfill.error) return { label: `History backfill paused · ${n(s.searchable)} of ${n(s.meetings)} meetings searchable`, value: null, tone: "amber" };
  if (!s.backfill.done) return { label: `Backfilling history… ${n(s.searchable)} of ${n(s.meetings)} searchable`, value: s.meetings > 0 ? Math.round((s.searchable / s.meetings) * 100) : 0, tone: "blue" };
  return { label: `${n(s.meetings)} meetings · ${n(s.searchable)} searchable${s.waiting ? ` · ${n(s.waiting)} waiting` : ""}`, value: null, tone: "green" };
}

/** What DAVE says while waiting for the first token. Counts come from the stream's start event only. */
export function searchingLine(coverage: AskCoverage | null): string {
  if (!coverage) return "Finding relevant excerpts…";
  if (coverage.used > 0) return `Searching ${coverage.searchable.toLocaleString("en-US")} meeting${coverage.searchable === 1 ? "" : "s"} · reading ${coverage.used}…`;
  return `Searching ${coverage.searchable.toLocaleString("en-US")} meeting${coverage.searchable === 1 ? "" : "s"}…`;
}

/** "Tue, Oct 21" in local time; empty for a bad date. */
export function meetingDay(iso: string): string {
  const d = new Date(Date.parse(iso));
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
}

/** What a chat message asks to be saved as, if anything. */
export type ExportIntent = { format: "pdf" | "docx" | "md"; convertOnly: boolean };

/**
 * "Turn this into a PDF" (convertOnly: export the last answer, no new question) versus
 * "Write a partner memo on the Yardi rollout as a Word doc" (ask, then save the answer).
 */
export function exportIntent(text: string): ExportIntent | null {
  const t = text.toLowerCase().replace(/\s+/g, " ").trim();
  const format = /\bpdf\b/.test(t) ? "pdf"
    : /\b(docx|word doc|word document|word file|ms word|microsoft word)\b|\b(in|as|to|into) (a )?word\b|\.docx?\b|\ba doc\b/.test(t) ? "docx"
    : /\bmarkdown\b|\.md\b|\bmd file\b/.test(t) ? "md" : null;
  if (!format) return null;
  // Asking about something ("what did the PDF say") is not a request for a file.
  if (/^(what|who|when|where|why|did|does|do|is|was|were|has|have)\b/.test(t) && !/\b(turn|make|create|write|export|save|put|give|draft|prepare|convert)\b/.test(t)) return null;
  const pronoun = /\b(this|that|it|the above|above|the answer|that answer|this answer|the last answer|these|those|the summary|that summary)\b/.test(t);
  const verb = /^(please |pls |can you |could you |now |ok |okay |great,? |nice,? )*(turn|convert|export|save|make|put|give me|send me|download|get)\b/.test(t);
  const words = t.split(" ").length;
  return { format, convertOnly: pronoun && (verb || words <= 6) && words <= 16 };
}

export const EXPORT_LABEL: Record<ExportIntent["format"], string> = { pdf: "PDF", docx: "Word", md: "Markdown" };
