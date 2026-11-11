import type { AskSource } from './types.ts';

/**
 * A shareable document built from Ask meetings answers: one neutral model that the
 * Markdown, Word and PDF writers all render. Citations [E<n>] are renumbered 1..n in
 * order of first use across the whole document, and listed once under Sources.
 */
export type Run = { text: string; bold?: boolean; italic?: boolean; code?: boolean; cite?: number };
export type Block =
  | { kind: 'title'; text: string }
  | { kind: 'meta'; text: string }
  | { kind: 'h1'; runs: Run[] }
  | { kind: 'h2'; runs: Run[] }
  | { kind: 'h3'; runs: Run[] }
  | { kind: 'p'; runs: Run[] }
  | { kind: 'li'; runs: Run[]; ordered: number | null; depth: number }
  | { kind: 'quote'; runs: Run[] }
  | { kind: 'rule' };
export type DocSource = { n: number; meetingTitle: string; meetingAt: string; time: string; speaker: string | null; excerpt: string; url: string | null };
export type Doc = { title: string; blocks: Block[]; sources: DocSource[] };

export type DocSection = { heading?: string | null; question?: string | null; markdown: string; sources: readonly AskSource[] };

const REF_GROUP = /\[\s*(E\d+(?:\s*[,;–-]\s*E\d+)*)\s*\]/g;

/** "12 Mar 2026" in UTC. */
export function docDay(iso: string): string {
  const t = Date.parse(iso);
  return Number.isFinite(t) ? new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }) : '';
}

/** Inline markdown: **bold**, *italic* / _italic_, `code`, and citation groups. */
export function parseInline(text: string, cite: (ref: string) => number | null): Run[] {
  const runs: Run[] = [];
  const push = (r: Run): void => {
    const last = runs.at(-1);
    if (last && !r.cite && !last.cite && !!last.bold === !!r.bold && !!last.italic === !!r.italic && !!last.code === !!r.code) last.text += r.text;
    else if (r.text || r.cite) runs.push(r);
  };
  const re = /(\*\*([^*]+)\*\*|__([^_]+)__|`([^`]+)`|\*([^*\s][^*]*)\*|(?<![\p{L}\p{N}])_([^_]+)_(?![\p{L}\p{N}])|\[\s*(E\d+(?:\s*[,;–-]\s*E\d+)*)\s*\])/gu;
  let at = 0;
  for (const m of text.matchAll(re)) {
    if (m.index > at) push({ text: text.slice(at, m.index) });
    if (m[2] ?? m[3]) push({ text: (m[2] ?? m[3])!, bold: true });
    else if (m[4]) push({ text: m[4], code: true });
    else if (m[5] ?? m[6]) push({ text: (m[5] ?? m[6])!, italic: true });
    else if (m[7]) {
      const refs = expandRefs(m[7]);
      const ns = [...new Set(refs.map(cite).filter((n): n is number => n !== null))].sort((a, b) => a - b);
      for (const n of ns) push({ text: String(n), cite: n });
    }
    at = m.index + m[0].length;
  }
  if (at < text.length) push({ text: text.slice(at) });
  // Text never ends with a space before a citation or punctuation.
  const out = runs.map((r, i) => (!r.cite && runs[i + 1]?.cite ? { ...r, text: r.text.replace(/\s+$/, '') } : r)).filter(r => r.cite || r.text);
  // A dropped citation at the end leaves no trailing space.
  const last = out.at(-1);
  if (last && !last.cite) last.text = last.text.replace(/\s+$/, '');
  return out.filter(r => r.cite || r.text);
}

/** "E3, E5" or "E3–E5" → ["E3","E5"] / ["E3","E4","E5"]. */
function expandRefs(group: string): string[] {
  const out: string[] = [];
  for (const part of group.split(/\s*[,;]\s*/)) {
    const range = /^E(\d+)\s*[–-]\s*E(\d+)$/.exec(part.trim());
    if (range) { const [a, b] = [Number(range[1]), Number(range[2])]; for (let i = a; i <= Math.min(b, a + 50); i++) out.push(`E${i}`); }
    else if (/^E\d+$/.test(part.trim())) out.push(part.trim());
  }
  return out;
}

/** Builds the document. Each section has its own E-numbering; the document numbers sources once, in order of use. */
export function buildDoc(input: { title: string; meta?: string | null; sections: readonly DocSection[] }): Doc {
  const blocks: Block[] = [{ kind: 'title', text: input.title.trim() || 'Meeting notes' }];
  if (input.meta) blocks.push({ kind: 'meta', text: input.meta });
  const sources: DocSource[] = [];
  const numberOf = new Map<string, number>();
  input.sections.forEach((section, si) => {
    const byRef = new Map(section.sources.map(s => [s.ref, s]));
    const cite = (ref: string): number | null => {
      const s = byRef.get(ref);
      if (!s) return null;
      const key = `${s.recordingId}|${s.atSeconds}|${s.kind}|${s.excerpt.slice(0, 80)}`;
      let n = numberOf.get(key);
      if (n === undefined) {
        n = sources.length + 1;
        numberOf.set(key, n);
        sources.push({ n, meetingTitle: s.meetingTitle, meetingAt: s.meetingAt, time: s.time, speaker: s.speaker, excerpt: s.excerpt, url: s.url });
      }
      return n;
    };
    if (si > 0 && input.sections.length > 1) blocks.push({ kind: 'rule' });
    if (section.heading) blocks.push({ kind: 'h1', runs: [{ text: section.heading }] });
    if (section.question) blocks.push({ kind: 'quote', runs: [{ text: section.question, italic: true }] });
    let markdown = section.markdown;
    // The document title already says what the answer's own top heading would.
    const first = /^\s*#\s+(.+)\n?/.exec(markdown);
    if (first && si === 0 && first[1]!.trim().toLowerCase() === input.title.trim().toLowerCase()) markdown = markdown.slice(first[0].length);
    blocks.push(...markdownBlocks(markdown, cite));
  });
  return { title: input.title.trim() || 'Meeting notes', blocks, sources };
}

/** Block-level markdown: headings, bullets (nested by indent), numbered lists, quotes, rules, paragraphs. */
export function markdownBlocks(markdown: string, cite: (ref: string) => number | null = () => null): Block[] {
  const blocks: Block[] = [];
  let para: string[] = [];
  const flush = (): void => { if (para.length) { blocks.push({ kind: 'p', runs: parseInline(para.join(' '), cite) }); para = []; } };
  let inCode = false;
  for (const raw of markdown.replace(/\r\n?/g, '\n').split('\n')) {
    if (/^\s*```/.test(raw)) { flush(); inCode = !inCode; continue; }
    if (inCode) { blocks.push({ kind: 'p', runs: [{ text: raw, code: true }] }); continue; }
    const line = raw.replace(/\s+$/, '');
    if (!line.trim()) { flush(); continue; }
    const h = /^(#{1,6})\s+(.*)$/.exec(line.trim());
    if (h) { flush(); const level = h[1]!.length; const runs = parseInline(h[2]!, cite); blocks.push(level <= 1 ? { kind: 'h1', runs } : level === 2 ? { kind: 'h2', runs } : { kind: 'h3', runs }); continue; }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { flush(); blocks.push({ kind: 'rule' }); continue; }
    const li = /^(\s*)([-*+•]|(\d+)[.)])\s+(.*)$/.exec(line);
    if (li) {
      flush();
      const depth = Math.min(3, Math.floor(li[1]!.replace(/\t/g, '  ').length / 2));
      blocks.push({ kind: 'li', runs: parseInline(li[4]!, cite), ordered: li[3] ? Number(li[3]) : null, depth });
      continue;
    }
    const q = /^\s*>\s?(.*)$/.exec(line);
    if (q) { flush(); blocks.push({ kind: 'quote', runs: parseInline(q[1]!, cite) }); continue; }
    // A line continuing the previous list item.
    const last = blocks.at(-1);
    if (!para.length && last?.kind === 'li' && /^\s{2,}\S/.test(raw)) { last.runs.push({ text: ` ${line.trim()}` }); continue; }
    para.push(line.trim());
  }
  flush();
  return blocks;
}

export const runText = (runs: readonly Run[]): string => runs.map(r => (r.cite ? `[${r.text}]` : r.text)).join('');

/** One line per source for every writer: "Meeting — 12 Mar 2026, 00:12:00 — Speaker". */
export function sourceLine(s: DocSource): string {
  return [s.meetingTitle, [docDay(s.meetingAt), s.time && s.time !== '00:00:00' ? s.time : ''].filter(Boolean).join(', '), s.speaker ?? ''].filter(Boolean).join(' — ');
}

/** Safe file name: letters, digits, spaces and dashes; never empty; at most 80 characters. */
export function fileStem(title: string): string {
  const stem = title.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^\p{L}\p{N} _-]+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 80).trim();
  return stem || 'Meeting notes';
}
