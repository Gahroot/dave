/**
 * Files shared in an Ask chat (contracts, proposals, notes, screenshots with text). They go through DAVE's
 * document store (Talk to DAVE uses the same one), and their text joins the evidence: each excerpt gets an
 * [E<n>] ref like a meeting moment, so answers cite the file and page they used.
 */
import type { AskSource } from './types.ts';
import { searchTerms } from './index.ts';

/** What Ask needs from the document store. Text is already secret-redacted by the store. */
export type AskFileStore = {
  settled(id: string): Promise<{ id: string; name: string; kind: string; pages: number | null; textState: string } | null>;
  read(id: string, options: { offset?: number }): { text: string; nextOffset: number | null } | null;
};

export type AskFile = { id: string; name: string; kind: string; pages: number | null; textState: string; text: string };

/** At most this many files in one chat, and this much text read from each. */
export const MAX_ASK_FILES = 8;
const MAX_FILE_CHARS = 400_000;
const CHUNK_CHARS = 1_400;
export const FILE_ID = /^[a-f0-9]{16}$/;

/** Waits (bounded) for each file's text, then reads it whole. Unknown ids are skipped. */
export async function loadFiles(store: AskFileStore, ids: readonly string[], waitMs = 30_000): Promise<AskFile[]> {
  const out: AskFile[] = [];
  for (const id of ids.slice(0, MAX_ASK_FILES)) {
    const timeout = new Promise<null>(resolve => setTimeout(() => resolve(null), waitMs).unref?.());
    const meta = await Promise.race([store.settled(id), timeout]).catch(() => null);
    if (!meta) continue;
    let text = '';
    if (meta.textState === 'ready') {
      let offset: number | null = 0;
      while (offset !== null && text.length < MAX_FILE_CHARS) {
        const part = store.read(id, { offset });
        if (!part) break;
        text += part.text;
        offset = part.nextOffset;
      }
    }
    out.push({ id: meta.id, name: meta.name, kind: meta.kind, pages: meta.pages, textState: meta.textState, text: text.slice(0, MAX_FILE_CHARS) });
  }
  return out;
}

type Chunk = { file: AskFile; page: number | null; at: number; text: string; score: number };

/** Paragraph-aligned pieces of about CHUNK_CHARS, keeping each PDF page (split on \f) separate. */
export function chunkFile(file: AskFile): Omit<Chunk, 'score'>[] {
  const pages = file.text.split('\f');
  const paged = pages.length > 1 || file.kind === 'pdf';
  const out: Omit<Chunk, 'score'>[] = [];
  let at = 0;
  pages.forEach((pageText, i) => {
    let buf = '';
    const flush = () => { const t = buf.replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim(); if (t) out.push({ file, page: paged ? i + 1 : null, at: at++, text: t }); buf = ''; };
    for (const para of pageText.split(/\n\s*\n/)) {
      if (buf && buf.length + para.length > CHUNK_CHARS) flush();
      if (para.length > CHUNK_CHARS * 1.5) {
        for (let s = 0; s < para.length; s += CHUNK_CHARS) { buf = para.slice(s, s + CHUNK_CHARS); flush(); }
        continue;
      }
      buf += (buf ? '\n\n' : '') + para;
    }
    flush();
  });
  return out;
}

const where = (c: Pick<Chunk, 'page' | 'at'>): string => c.page ? `p. ${c.page}` : `part ${c.at + 1}`;

/**
 * Evidence for the shared files, numbered from `firstRef`. Everything fits when it can; otherwise the parts that
 * share the most words with the question (and the opening of each file, which usually says what it is) are kept,
 * in reading order.
 */
export function fileEvidence(files: readonly AskFile[], input: { question: string; previousQuestion?: string | null; firstRef: number; budget: number }):
  { sources: AskSource[]; text: string; notes: string[]; truncated: boolean } {
  const notes: string[] = [];
  const unreadable = files.filter(f => !f.text.trim());
  for (const f of unreadable) notes.push(`DAVE could not read any text in the shared file "${f.name}"${f.kind === 'image' ? ' (an image with no readable text)' : ''}.`);
  let terms = searchTerms(input.question).map(t => t.toLowerCase());
  if (terms.length < 3 && input.previousQuestion) terms = [...new Set([...terms, ...searchTerms(input.previousQuestion).map(t => t.toLowerCase())])];
  const chunks: Chunk[] = files.flatMap(chunkFile).map(c => {
    const lower = c.text.toLowerCase();
    const hits = terms.reduce((n, t) => n + (lower.includes(t) ? 1 : 0), 0);
    return { ...c, score: hits + (c.at === 0 ? 2.5 : c.at < 3 ? 0.5 : 0) };
  });
  const total = chunks.reduce((n, c) => n + Buffer.byteLength(c.text), 0);
  let keep = chunks;
  let truncated = false;
  if (total > input.budget) {
    truncated = true;
    const ranked = [...chunks].sort((a, b) => b.score - a.score || a.at - b.at);
    const chosen = new Set<Chunk>();
    let used = 0;
    for (const c of ranked) {
      const size = Buffer.byteLength(c.text);
      if (used + size > input.budget) continue;
      chosen.add(c); used += size;
    }
    keep = chunks.filter(c => chosen.has(c));
    notes.push('The shared files are longer than fits in one answer; the parts that best match the question were used.');
  }
  const order = new Map(files.map((f, i) => [f.id, i]));
  keep.sort((a, b) => order.get(a.file.id)! - order.get(b.file.id)! || a.at - b.at);
  const sources: AskSource[] = [];
  const lines: string[] = [];
  let current = '';
  for (const c of keep) {
    if (c.file.id !== current) {
      current = c.file.id;
      lines.push('', `## Shared file: ${c.file.name} (${c.file.kind}${c.file.pages ? `, ${c.file.pages} pages` : ''}; shared by the user, not a meeting)`);
    }
    const ref = `E${input.firstRef + sources.length}`;
    lines.push(`[${ref}] ${where(c)}: ${c.text}`);
    sources.push({ ref, recordingId: '', meetingTitle: c.file.name, meetingAt: '', atSeconds: c.page ?? c.at, time: where(c), speaker: null,
      excerpt: c.text.length > 700 ? `${c.text.slice(0, 699)}…` : c.text, kind: 'file', url: null, documentId: c.file.id });
  }
  return { sources, text: lines.join('\n').trim(), notes, truncated };
}

/** The file chips stored on a user turn: one per attached file, no text. */
export function attachmentSources(files: readonly Pick<AskFile, 'id' | 'name' | 'kind' | 'pages'>[]): AskSource[] {
  return files.map((f, i) => ({ ref: `F${i + 1}`, recordingId: '', meetingTitle: f.name, meetingAt: '', atSeconds: 0, time: f.kind, speaker: null,
    excerpt: f.pages ? `${f.pages} page${f.pages === 1 ? '' : 's'}` : '', kind: 'file' as const, url: null, documentId: f.id }));
}
