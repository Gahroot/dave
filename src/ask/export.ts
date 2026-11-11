import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { buildDoc, docDay, fileStem, type DocSection } from './document.ts';
import { toDocx, toMarkdown, toPdf } from './writers.ts';
import type { AskSource } from './types.ts';

export type ExportFormat = 'pdf' | 'docx' | 'md';
export const EXPORT_FORMATS: readonly ExportFormat[] = ['pdf', 'docx', 'md'];
export type ExportResult = { name: string; path: string; bytes: number; format: ExportFormat };

const EXT: Record<ExportFormat, string> = { pdf: '.pdf', docx: '.docx', md: '.md' };
const OPEN = '/usr/bin/open';

/** "Prepared 11 Nov 2026 · from 3 meetings, 3 Jun – 14 Oct 2026". */
export function metaLine(sources: readonly AskSource[], now: Date): string {
  const meetings = [...new Map(sources.filter(s => s.recordingId && s.meetingAt).map(s => [s.recordingId, s.meetingAt])).values()].sort();
  const span = meetings.length ? (meetings.length === 1 ? docDay(meetings[0]!) : `${docDay(meetings[0]!)} – ${docDay(meetings.at(-1)!)}`) : '';
  return [`Prepared ${docDay(now.toISOString())}`, meetings.length ? `from ${meetings.length} meeting${meetings.length === 1 ? '' : 's'}, ${span}` : ''].filter(Boolean).join(' · ');
}

/** The answer's own top heading makes the best title; else the given fallback. */
export function titleOf(markdown: string, fallback: string): string {
  const h = /^\s*#{1,2}\s+(.+)$/m.exec(markdown);
  const title = (h?.[1] ?? fallback).replace(/\*\*|__|`/g, '').replace(/\[\s*E\d+[^\]]*\]/g, '').replace(/\s+/g, ' ').trim();
  return title.slice(0, 120) || 'Meeting notes';
}

/**
 * Writes shareable files into one folder (the owner's Downloads by default). Never
 * overwrites: a second export of the same title becomes "Title (2).pdf". Only files
 * this exporter wrote can be opened or revealed, through the fixed macOS `open` binary.
 */
export function createExporter(options: { dir: string; now?: () => Date; open?: (args: string[]) => Promise<void> }) {
  const now = options.now ?? (() => new Date());
  const written = new Set<string>();
  const run = options.open ?? ((args: string[]) => new Promise<void>((resolve, reject) => {
    execFile(OPEN, args, { env: { PATH: '/usr/bin:/bin' }, timeout: 10_000, windowsHide: true }, error => (error ? reject(error) : resolve()));
  }));
  return {
    dir: options.dir,
    write(input: { title: string; sections: readonly DocSection[]; format: ExportFormat; meta?: string | null }): ExportResult {
      const at = now();
      const allSources = input.sections.flatMap(s => s.sources);
      const doc = buildDoc({ title: input.title, meta: input.meta ?? metaLine(allSources, at), sections: input.sections });
      const data = input.format === 'pdf' ? toPdf(doc, at) : input.format === 'docx' ? toDocx(doc, at) : Buffer.from(toMarkdown(doc), 'utf8');
      fs.mkdirSync(options.dir, { recursive: true });
      const stem = fileStem(input.title);
      for (let i = 1; i < 1000; i++) {
        const name = `${stem}${i === 1 ? '' : ` (${i})`}${EXT[input.format]}`;
        const file = path.join(options.dir, name);
        try {
          fs.writeFileSync(file, data, { flag: 'wx', mode: 0o644 });
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'EEXIST') continue;
          throw error;
        }
        written.add(name);
        return { name, path: file, bytes: data.length, format: input.format };
      }
      throw new Error('Too many files with this name');
    },
    /** Opens (or shows in Finder) a file this exporter wrote. False for anything else. */
    async open(name: string, reveal: boolean): Promise<boolean> {
      if (!written.has(name) || path.basename(name) !== name) return false;
      const file = path.join(options.dir, name);
      if (!fs.existsSync(file)) return false;
      await run(reveal ? ['-R', file] : [file]);
      return true;
    },
  };
}

export type Exporter = ReturnType<typeof createExporter>;
