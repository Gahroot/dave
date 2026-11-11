import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { inflateRawSync, inflateSync } from 'node:zlib';
import { buildDoc, fileStem, markdownBlocks, parseInline } from '../src/ask/document.ts';
import { toDocx, toMarkdown, toPdf } from '../src/ask/writers.ts';
import { createExporter, metaLine, titleOf } from '../src/ask/export.ts';
import type { AskSource } from '../src/ask/types.ts';

const src = (ref: string, over: Partial<AskSource> = {}): AskSource => ({ ref, recordingId: `r${ref}`, meetingTitle: `Meeting ${ref}`, meetingAt: '2026-06-03T15:00:00.000Z',
  atSeconds: 100, time: '00:01:40', speaker: 'Brent', excerpt: `Quote ${ref}`, kind: 'transcript', url: 'https://fathom.video/calls/1?timestamp=100', ...over });
const MD = `Intro with **bold** and *italic* [E2].

## Decisions
- First decision [E1, E2]
  - Nested detail [E9]
1. Numbered item

> A quoted line

Done [E1–E2].`;

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });

/** Entry names and contents of a zip written by `zip()`. */
function unzip(buf: Buffer): Map<string, string> {
  const out = new Map<string, string>();
  let at = 0;
  while (buf.readUInt32LE(at) === 0x04034b50) {
    const size = buf.readUInt32LE(at + 18);
    const nameLen = buf.readUInt16LE(at + 26);
    const name = buf.subarray(at + 30, at + 30 + nameLen).toString('utf8');
    const data = buf.subarray(at + 30 + nameLen, at + 30 + nameLen + size);
    out.set(name, inflateRawSync(data).toString('utf8'));
    at += 30 + nameLen + size;
  }
  return out;
}

describe('document model', () => {
  it('parses inline markdown and renumbers citations by first use, once per source', () => {
    const doc = buildDoc({ title: 'Notes', sections: [{ markdown: MD, sources: [src('E1'), src('E2', { recordingId: 'r2', meetingTitle: 'Second' })] }] });
    expect(doc.sources.map(s => [s.n, s.meetingTitle])).toEqual([[1, 'Second'], [2, 'Meeting E1']]);
    const intro = doc.blocks.find(b => b.kind === 'p')!;
    expect(intro.kind === 'p' && intro.runs).toEqual([{ text: 'Intro with ' }, { text: 'bold', bold: true }, { text: ' and ' }, { text: 'italic', italic: true }, { text: '1', cite: 1 }, { text: '.' }]);
    // Unknown refs ([E9]) vanish; ranges expand.
    expect(JSON.stringify(doc.blocks)).not.toContain('E9');
    const last = doc.blocks.at(-1)!;
    expect(last.kind === 'p' && last.runs.filter(r => r.cite).map(r => r.cite)).toEqual([1, 2]);
    expect(markdownBlocks('- a\n  - b\n1) c').map(b => b.kind === 'li' ? [b.depth, b.ordered] : null)).toEqual([[0, null], [1, null], [0, 1]]);
    expect(parseInline('snake_case_word', () => null)).toEqual([{ text: 'snake_case_word' }]);
  });

  it('merges several answers into one document with one source list', () => {
    const shared = src('E1');
    const doc = buildDoc({ title: 'Chat', sections: [
      { question: 'Q1', markdown: 'A [E1]', sources: [shared] },
      { question: 'Q2', markdown: 'B [E1] [E2]', sources: [{ ...shared }, src('E2', { recordingId: 'x', excerpt: 'other' })] },
    ] });
    expect(doc.sources).toHaveLength(2);
    expect(doc.blocks.filter(b => b.kind === 'quote')).toHaveLength(2);
    expect(doc.blocks.some(b => b.kind === 'rule')).toBe(true);
  });

  it('makes safe file names and good titles', () => {
    expect(fileStem('Triten × Black/Mountain: Q3 "plan"')).toBe('Triten Black Mountain Q3 plan');
    expect(fileStem('///')).toBe('Meeting notes');
    expect(titleOf('## Brent: open items [E1]\nbody', 'x')).toBe('Brent: open items');
    expect(titleOf('no heading', 'What did Brent promise?')).toBe('What did Brent promise?');
    expect(metaLine([src('E1'), src('E2', { recordingId: 'b', meetingAt: '2026-10-14T00:00:00Z' })], new Date('2026-11-11T09:00:00Z'))).toBe('Prepared 11 Nov 2026 · from 2 meetings, 3 Jun 2026 – 14 Oct 2026');
  });
});

describe('writers', () => {
  const doc = buildDoc({ title: 'Brent – Triten', meta: 'Prepared today', sections: [{ markdown: MD, sources: [src('E1'), src('E2', { recordingId: 'r2' })] }] });

  it('writes Markdown with footnotes and Fathom links', () => {
    const md = toMarkdown(doc);
    expect(md).toMatch(/^# Brent – Triten\n\n_Prepared today_\n/);
    expect(md).toContain('*italic*[^1]');
    expect(md).toContain('- First decision[^1][^2]\n  - Nested detail\n1. Numbered item\n\n> A quoted line');
    expect(md).toContain('[^2]: Meeting E1 — 3 Jun 2026, 00:01:40 — Brent — “Quote E1” ([play in Fathom](https://fathom.video/calls/1?timestamp=100))');
  });

  it('writes a valid Word document (zip with the required parts, escaped text, hyperlinks)', () => {
    const files = unzip(toDocx(buildDoc({ title: 'A <b> & "c"', sections: [{ markdown: 'x [E1]', sources: [src('E1')] }] })));
    expect([...files.keys()].sort()).toEqual(['[Content_Types].xml', '_rels/.rels', 'docProps/core.xml', 'word/_rels/document.xml.rels', 'word/document.xml', 'word/styles.xml']);
    const body = files.get('word/document.xml')!;
    expect(body).toContain('A &lt;b&gt; &amp; &quot;c&quot;');
    expect(body).toContain('Play in Fathom');
    expect(files.get('word/_rels/document.xml.rels')).toContain('Target="https://fathom.video/calls/1?timestamp=100" TargetMode="External"');
  });

  it('writes a well-formed PDF: header, xref offsets that point at objects, links, text', () => {
    const pdf = toPdf(doc, new Date('2026-11-11T09:00:00Z'));
    const text = pdf.toString('latin1');
    expect(text.startsWith('%PDF-1.4')).toBe(true);
    expect(text.trimEnd().endsWith('%%EOF')).toBe(true);
    const xref = Number(/startxref\s+(\d+)/.exec(text)![1]);
    expect(text.slice(xref, xref + 4)).toBe('xref');
    const offsets = [...text.slice(xref).matchAll(/^(\d{10}) 00000 n/gm)].map(m => Number(m[1]));
    for (const [i, off] of offsets.entries()) expect(text.slice(off, off + 12)).toMatch(new RegExp(`^${i + 1} 0 obj`));
    expect(text).toContain('/URI (https://fathom.video/calls/1?timestamp=100)');
    const streams = [...text.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)].map(m => { try { return inflateSync(Buffer.from(m[1]!, 'latin1')).toString('latin1'); } catch { return m[1]!; } }).join('\n');
    expect(streams).toContain('(First)');
    expect(streams).toContain('(Sources)');
  });

  it('breaks long documents across pages', () => {
    const long = Array.from({ length: 140 }, (_, i) => `- Item ${i} with some words to fill the line [E1]`).join('\n');
    const pdf = toPdf(buildDoc({ title: 'Long', sections: [{ markdown: long, sources: [src('E1')] }] })).toString('latin1');
    expect(Number(/\/Count (\d+)/.exec(pdf)![1])).toBeGreaterThan(2);
  });
});

describe('exporter', () => {
  it('writes into the folder without overwriting, and opens only its own files', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dave-export-')); dirs.push(dir);
    const opened: string[][] = [];
    const ex = createExporter({ dir: path.join(dir, 'Downloads'), now: () => new Date('2026-11-11T09:00:00Z'), open: async args => { opened.push(args); } });
    const a = ex.write({ title: 'Brent: plan', format: 'pdf', sections: [{ markdown: 'x', sources: [] }] });
    const b = ex.write({ title: 'Brent: plan', format: 'pdf', sections: [{ markdown: 'y', sources: [] }] });
    expect([a.name, b.name]).toEqual(['Brent plan.pdf', 'Brent plan (2).pdf']);
    expect(fs.readFileSync(a.path).subarray(0, 5).toString()).toBe('%PDF-');
    expect(await ex.open(a.name, true)).toBe(true);
    expect(opened).toEqual([['-R', a.path]]);
    fs.writeFileSync(path.join(dir, 'Downloads', 'other.pdf'), 'x');
    expect(await ex.open('other.pdf', false)).toBe(false);
    expect(await ex.open('../Brent plan.pdf', false)).toBe(false);
    expect(opened).toHaveLength(1);
  });
});
