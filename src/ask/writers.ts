import { crc32, deflateRawSync, deflateSync } from 'node:zlib';
import { docDay, runText, sourceLine, type Block, type Doc, type Run } from './document.ts';

/* ------------------------------------------------------------------ Markdown */

export function toMarkdown(doc: Doc): string {
  const inline = (runs: readonly Run[]): string => runs.map(r => {
    if (r.cite) return `[^${r.text}]`;
    if (r.code) return `\`${r.text}\``;
    if (r.bold && r.italic) return `***${r.text}***`;
    if (r.bold) return `**${r.text}**`;
    if (r.italic) return `*${r.text}*`;
    return r.text;
  }).join('');
  const out: string[] = [];
  let prev: Block['kind'] | null = null;
  for (const b of doc.blocks) {
    // A list ends with a blank line before whatever follows it.
    if (prev === 'li' && b.kind !== 'li') out.push('');
    prev = b.kind;
    if (b.kind === 'title') out.push(`# ${b.text}`, '');
    else if (b.kind === 'meta') out.push(`_${b.text}_`, '');
    else if (b.kind === 'h1') out.push(`## ${inline(b.runs)}`, '');
    else if (b.kind === 'h2') out.push(`### ${inline(b.runs)}`, '');
    else if (b.kind === 'h3') out.push(`#### ${inline(b.runs)}`, '');
    else if (b.kind === 'p') out.push(inline(b.runs), '');
    else if (b.kind === 'quote') out.push(`> ${inline(b.runs)}`, '');
    else if (b.kind === 'rule') out.push('---', '');
    else out.push(`${'  '.repeat(b.depth)}${b.ordered !== null ? `${b.ordered}.` : '-'} ${inline(b.runs)}`);
  }
  const text = out.join('\n');
  const notes = doc.sources.map(s => `[^${s.n}]: ${sourceLine(s)}${s.excerpt ? ` — “${s.excerpt.replace(/\s+/g, ' ').slice(0, 400)}”` : ''}${s.url ? ` ([play in Fathom](${s.url}))` : ''}`);
  return `${text.trim()}\n${notes.length ? `\n## Sources\n\n${notes.join('\n')}\n` : ''}`;
}

/* ------------------------------------------------------------------ Word (.docx) */

const xml = (s: string): string => s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** A zip archive (deflate), enough for Office Open XML. */
export function zip(files: readonly { name: string; data: Buffer }[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const f of files) {
    const name = Buffer.from(f.name, 'utf8');
    const packed = deflateRawSync(f.data);
    const crc = crc32(f.data) >>> 0;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6); local.writeUInt16LE(8, 8);
    local.writeUInt32LE(0, 10); local.writeUInt32LE(crc, 14); local.writeUInt32LE(packed.length, 18); local.writeUInt32LE(f.data.length, 22);
    local.writeUInt16LE(name.length, 26); local.writeUInt16LE(0, 28);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt16LE(0x0800, 8); central.writeUInt16LE(8, 10);
    central.writeUInt32LE(0, 12); central.writeUInt32LE(crc, 16); central.writeUInt32LE(packed.length, 20); central.writeUInt32LE(f.data.length, 24);
    central.writeUInt16LE(name.length, 28); central.writeUInt32LE(offset, 42);
    locals.push(local, name, packed);
    centrals.push(central, name);
    offset += local.length + name.length + packed.length;
  }
  const dir = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(dir.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, dir, end]);
}

export function toDocx(doc: Doc, now = new Date()): Buffer {
  const links: string[] = [];
  const link = (url: string): string => { links.push(url); return `rLink${links.length}`; };
  const run = (r: Run): string => {
    const props = [
      r.bold ? '<w:b/>' : '', r.italic ? '<w:i/>' : '',
      r.code ? '<w:rFonts w:ascii="Menlo" w:hAnsi="Menlo"/><w:sz w:val="19"/>' : '',
      r.cite ? '<w:color w:val="1859B7"/><w:vertAlign w:val="superscript"/>' : '',
    ].join('');
    return `<w:r>${props ? `<w:rPr>${props}</w:rPr>` : ''}<w:t xml:space="preserve">${xml(r.cite ? `[${r.text}]` : r.text)}</w:t></w:r>`;
  };
  const para = (style: string | null, inner: string, extra = ''): string =>
    `<w:p><w:pPr>${style ? `<w:pStyle w:val="${style}"/>` : ''}${extra}</w:pPr>${inner}</w:p>`;
  const body: string[] = [];
  for (const b of doc.blocks) {
    if (b.kind === 'title') body.push(para('Title', run({ text: b.text })));
    else if (b.kind === 'meta') body.push(para('Subtitle', run({ text: b.text })));
    else if (b.kind === 'h1') body.push(para('Heading1', b.runs.map(run).join('')));
    else if (b.kind === 'h2') body.push(para('Heading2', b.runs.map(run).join('')));
    else if (b.kind === 'h3') body.push(para('Heading3', b.runs.map(run).join('')));
    else if (b.kind === 'p') body.push(para(null, b.runs.map(run).join('')));
    else if (b.kind === 'quote') body.push(para('Quote', b.runs.map(run).join('')));
    else if (b.kind === 'rule') body.push(para(null, '', '<w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="C9CED6"/></w:pBdr>'));
    else {
      const indent = 360 + b.depth * 360;
      const marker = b.ordered !== null ? `${b.ordered}.` : b.depth % 2 ? '◦' : '•';
      body.push(para('ListParagraph', run({ text: `${marker}\t` }) + b.runs.map(run).join(''),
        `<w:tabs><w:tab w:val="left" w:pos="${indent}"/></w:tabs><w:ind w:left="${indent}" w:hanging="300"/>`));
    }
  }
  if (doc.sources.length) {
    body.push(para('Heading1', run({ text: 'Sources' })));
    for (const s of doc.sources) {
      const head = `${run({ text: `[${s.n}] `, bold: true })}${run({ text: sourceLine(s) })}`;
      const play = s.url ? ` <w:hyperlink r:id="${link(s.url)}" w:history="1"><w:r><w:rPr><w:rStyle w:val="Hyperlink"/></w:rPr><w:t xml:space="preserve">Play in Fathom</w:t></w:r></w:hyperlink>` : '';
      body.push(para('SourceItem', `${head}${play ? run({ text: ' · ' }) + play : ''}`));
      if (s.excerpt) body.push(para('SourceQuote', run({ text: `“${s.excerpt.replace(/\s+/g, ' ').slice(0, 600)}”`, italic: true })));
    }
  }
  const document = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>${body.join('')}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1300" w:right="1300" w:bottom="1300" w:left="1300" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr></w:body></w:document>`;
  const style = (id: string, name: string, ppr: string, rpr: string, basedOn = 'Normal'): string =>
    `<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${name}"/><w:basedOn w:val="${basedOn}"/><w:qFormat/><w:pPr>${ppr}</w:pPr><w:rPr>${rpr}</w:rPr></w:style>`;
  const styles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:eastAsia="Calibri" w:cs="Calibri"/><w:sz w:val="22"/><w:color w:val="1F2329"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="140" w:line="288" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>
<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>
${style('Title', 'Title', '<w:spacing w:after="60"/>', '<w:b/><w:sz w:val="44"/><w:color w:val="111418"/>')}
${style('Subtitle', 'Subtitle', '<w:spacing w:after="280"/>', '<w:sz w:val="19"/><w:color w:val="5F6B7A"/>')}
${style('Heading1', 'heading 1', '<w:keepNext/><w:spacing w:before="320" w:after="100"/><w:outlineLvl w:val="0"/>', '<w:b/><w:sz w:val="30"/><w:color w:val="111418"/>')}
${style('Heading2', 'heading 2', '<w:keepNext/><w:spacing w:before="240" w:after="80"/><w:outlineLvl w:val="1"/>', '<w:b/><w:sz w:val="26"/><w:color w:val="1F2329"/>')}
${style('Heading3', 'heading 3', '<w:keepNext/><w:spacing w:before="200" w:after="60"/><w:outlineLvl w:val="2"/>', '<w:b/><w:sz w:val="23"/>')}
${style('ListParagraph', 'List Paragraph', '<w:spacing w:after="70"/>', '')}
${style('Quote', 'Quote', '<w:ind w:left="360"/><w:pBdr><w:left w:val="single" w:sz="12" w:space="8" w:color="9AA4B2"/></w:pBdr>', '<w:color w:val="4A5563"/>')}
${style('SourceItem', 'Source', '<w:spacing w:before="120" w:after="20"/>', '<w:sz w:val="19"/>')}
${style('SourceQuote', 'Source quote', '<w:ind w:left="360"/><w:spacing w:after="80"/>', '<w:sz w:val="18"/><w:color w:val="5F6B7A"/>')}
<w:style w:type="character" w:styleId="Hyperlink"><w:name w:val="Hyperlink"/><w:rPr><w:color w:val="1859B7"/><w:u w:val="single"/></w:rPr></w:style>
</w:styles>`;
  const rels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>${links.map((u, i) => `<Relationship Id="rLink${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="${xml(u)}" TargetMode="External"/>`).join('')}</Relationships>`;
  const iso = now.toISOString().replace(/\.\d{3}Z$/, 'Z');
  const files = [
    { name: '[Content_Types].xml', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>` },
    { name: '_rels/.rels', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rDoc" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/><Relationship Id="rCore" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>` },
    { name: 'docProps/core.xml', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>${xml(doc.title)}</dc:title><dc:creator>DAVE</dc:creator><dcterms:created xsi:type="dcterms:W3CDTF">${iso}</dcterms:created></cp:coreProperties>` },
    { name: 'word/document.xml', data: document },
    { name: 'word/styles.xml', data: styles },
    { name: 'word/_rels/document.xml.rels', data: rels },
  ];
  return zip(files.map(f => ({ name: f.name, data: Buffer.from(f.data, 'utf8') })));
}

/* ------------------------------------------------------------------ PDF */

// Advance widths (1/1000 em) for printable ASCII 32..126, from the standard Helvetica AFMs.
const HELV = [278,278,355,556,556,889,667,191,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,278,278,584,584,584,556,1015,667,667,722,722,667,611,778,722,278,500,667,556,833,722,778,667,778,722,667,611,722,667,944,667,667,611,278,278,278,469,556,333,556,556,500,556,556,278,556,556,222,222,500,222,833,556,556,556,556,333,500,278,556,500,722,500,500,500,334,260,334,584];
const HELV_BOLD = [278,333,474,556,556,889,722,238,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,333,333,584,584,584,611,975,722,722,722,722,667,611,778,722,278,556,722,611,833,722,778,667,778,722,667,611,722,667,944,667,667,611,333,278,333,584,556,333,556,611,556,611,556,333,611,611,278,278,556,278,889,611,611,611,611,389,556,333,611,556,778,556,556,500,389,280,389,584];
const COURIER = 600;
/** Unicode → WinAnsi byte for the characters that matter in meeting notes. */
const WIN: Record<string, number> = { '€': 0x80, '‚': 0x82, '„': 0x84, '…': 0x85, '‘': 0x91, '’': 0x92, '“': 0x93, '”': 0x94, '•': 0x95, '–': 0x96, '—': 0x97, '™': 0x99, '◦': 0x95 };
const WIN_WIDTH: Record<number, number> = { 0x80: 556, 0x82: 222, 0x84: 333, 0x85: 1000, 0x91: 222, 0x92: 222, 0x93: 333, 0x94: 333, 0x95: 350, 0x96: 556, 0x97: 1000, 0x99: 1000 };

type Font = 'R' | 'B' | 'I' | 'BI' | 'M';
function winBytes(text: string): number[] {
  const out: number[] = [];
  for (const ch of text.normalize('NFC')) {
    const c = ch.codePointAt(0)!;
    if (c >= 32 && c <= 126) out.push(c);
    else if (WIN[ch] !== undefined) out.push(WIN[ch]!);
    else if (c >= 0xa0 && c <= 0xff) out.push(c);
    else if (c === 9) out.push(32);
    else if (/[\u2010-\u2012]/.test(ch)) out.push(45);
    else if (c === 0x2192) out.push(...[45, 62]);
    else {
      // Accented letters outside Latin-1 fall back to their base letter.
      const base = ch.normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
      const b = base.codePointAt(0) ?? 63;
      out.push(base.length === 1 && b >= 32 && b <= 126 ? b : 63);
    }
  }
  return out;
}
function width(bytes: readonly number[], font: Font, size: number): number {
  let w = 0;
  for (const b of bytes) {
    if (font === 'M') w += COURIER;
    else if (b >= 32 && b <= 126) w += (font === 'B' || font === 'BI' ? HELV_BOLD : HELV)[b - 32]!;
    else w += WIN_WIDTH[b] ?? 556;
  }
  return (w * size) / 1000;
}
const pdfString = (bytes: readonly number[]): string =>
  `(${bytes.map(b => (b === 40 || b === 41 || b === 92 ? `\\${String.fromCharCode(b)}` : b < 32 || b > 126 ? `\\${b.toString(8).padStart(3, '0')}` : String.fromCharCode(b))).join('')})`;

type Piece = { bytes: number[]; font: Font; size: number; color: string; rise: number; width: number; space: boolean };
type Annot = { x: number; y: number; w: number; h: number; url: string };

const PAGE_W = 612, PAGE_H = 792, MARGIN_X = 64, TOP = 72, BOTTOM = 72;
const INK = '0.11 0.12 0.14', MUTED = '0.37 0.42 0.48', BLUE = '0.09 0.35 0.72', RULE = '0.79 0.81 0.84';

/** A PDF with real, selectable text: Helvetica, wrapped lines, page breaks, page numbers and clickable Fathom links. */
export function toPdf(doc: Doc, now = new Date()): Buffer {
  const pages: { ops: string[]; annots: Annot[] }[] = [];
  let page = { ops: [] as string[], annots: [] as Annot[] };
  pages.push(page);
  let y = PAGE_H - TOP;
  const newPage = (): void => { page = { ops: [], annots: [] }; pages.push(page); y = PAGE_H - TOP; };
  const ensure = (h: number): void => { if (y - h < BOTTOM) newPage(); };

  const piecesOf = (runs: readonly Run[], size: number, base: { font?: Font; color?: string } = {}): Piece[] => {
    const out: Piece[] = [];
    let lastCite = false;
    for (const r of runs) {
      const font: Font = r.code ? 'M' : r.bold || base.font === 'B' ? (r.italic || base.font === 'I' ? 'BI' : 'B') : r.italic || base.font === 'I' ? 'I' : 'R';
      if (r.cite) {
        // Neighbouring citations read "2,3", not "23".
        const bytes = winBytes(`${lastCite ? ',' : ''}${r.text}`);
        lastCite = true;
        out.push({ bytes, font: 'B', size: size * 0.62, color: BLUE, rise: size * 0.36, width: width(bytes, 'B', size * 0.62) + 1.2, space: false });
        continue;
      }
      lastCite = false;
      for (const part of r.text.split(/(\s+)/)) {
        if (!part) continue;
        const space = /^\s+$/.test(part);
        const bytes = winBytes(space ? ' ' : part);
        const s = r.code ? size * 0.92 : size;
        out.push({ bytes, font, size: s, color: base.color ?? INK, rise: 0, width: width(bytes, font, s), space });
      }
    }
    return out;
  };
  /** Lays pieces out in lines of `maxW`, starting at x; returns the line count. */
  const flow = (pieces: Piece[], x: number, maxW: number, leading: number, firstLinePrefix?: { text: string; x: number; font: Font; size: number; color: string }): void => {
    const lines: Piece[][] = [[]];
    let w = 0;
    for (const p of pieces) {
      let line = lines.at(-1)!;
      if (p.space) { if (line.length) { line.push(p); w += p.width; } continue; }
      if (w + p.width > maxW && line.length) {
        while (line.length && line.at(-1)!.space) w -= line.pop()!.width;
        line = []; lines.push(line); w = 0;
      }
      // A single word wider than the line is split by characters.
      if (p.width > maxW) {
        let chunk: number[] = [];
        for (const b of p.bytes) {
          if (width([...chunk, b], p.font, p.size) > maxW && chunk.length) { line.push({ ...p, bytes: chunk, width: width(chunk, p.font, p.size) }); line = []; lines.push(line); chunk = []; }
          chunk.push(b);
        }
        p.bytes = chunk; p.width = width(chunk, p.font, p.size);
        w = 0;
      }
      line.push(p); w += p.width;
    }
    lines.forEach((line, i) => {
      ensure(leading);
      y -= leading;
      if (i === 0 && firstLinePrefix) {
        const b = winBytes(firstLinePrefix.text);
        page.ops.push(`BT /F${firstLinePrefix.font} ${firstLinePrefix.size} Tf ${firstLinePrefix.color} rg 0 Ts ${firstLinePrefix.x.toFixed(2)} ${(y + 3).toFixed(2)} Td ${pdfString(b)} Tj ET`);
      }
      let cx = x;
      for (const p of line) {
        // Text rise is graphics state that outlives ET, so every piece sets its own.
        if (!p.space) page.ops.push(`BT /F${p.font} ${p.size.toFixed(2)} Tf ${p.color} rg ${p.rise.toFixed(2)} Ts ${cx.toFixed(2)} ${(y + 3).toFixed(2)} Td ${pdfString(p.bytes)} Tj ET`);
        cx += p.width;
      }
    });
  };
  const gap = (h: number): void => { y -= h; };
  const contentW = PAGE_W - MARGIN_X * 2;

  let prev: Block['kind'] | null = null;
  for (const b of doc.blocks) {
    if (prev === 'li' && b.kind !== 'li') gap(6);
    prev = b.kind;
    if (b.kind === 'title') { flow(piecesOf([{ text: b.text, bold: true }], 22), MARGIN_X, contentW, 28); gap(4); }
    else if (b.kind === 'meta') { flow(piecesOf([{ text: b.text }], 9.5, { color: MUTED }), MARGIN_X, contentW, 13); gap(14); }
    else if (b.kind === 'h1') { ensure(80); gap(12); flow(piecesOf(b.runs, 15, { font: 'B' }), MARGIN_X, contentW, 20); gap(4); }
    else if (b.kind === 'h2') { ensure(70); gap(10); flow(piecesOf(b.runs, 12.5, { font: 'B' }), MARGIN_X, contentW, 17); gap(3); }
    else if (b.kind === 'h3') { ensure(60); gap(8); flow(piecesOf(b.runs, 11, { font: 'B' }), MARGIN_X, contentW, 15); gap(2); }
    else if (b.kind === 'p') { flow(piecesOf(b.runs, 10.5), MARGIN_X, contentW, 15); gap(7); }
    else if (b.kind === 'quote') {
      const top = y;
      flow(piecesOf(b.runs, 10.5, { color: MUTED }), MARGIN_X + 14, contentW - 14, 15);
      page.ops.push(`${RULE} RG 2 w ${MARGIN_X + 3} ${Math.min(top, PAGE_H - TOP) - 2} m ${MARGIN_X + 3} ${y - 3} l S`);
      gap(8);
    } else if (b.kind === 'rule') { ensure(24); gap(10); page.ops.push(`${RULE} RG 0.75 w ${MARGIN_X} ${y} m ${PAGE_W - MARGIN_X} ${y} l S`); gap(12); }
    else {
      const indent = MARGIN_X + 14 + b.depth * 16;
      const marker = b.ordered !== null ? `${b.ordered}.` : b.depth % 2 ? '–' : '•';
      flow(piecesOf(b.runs, 10.5), indent, PAGE_W - MARGIN_X - indent, 15, { text: marker, x: indent - 12, font: b.ordered !== null ? 'R' : 'B', size: 10.5, color: MUTED });
      gap(3);
    }
  }
  if (doc.sources.length) {
    // The heading, the rule and the first source stay together.
    ensure(110); gap(16);
    page.ops.push(`${RULE} RG 0.75 w ${MARGIN_X} ${y} m ${PAGE_W - MARGIN_X} ${y} l S`);
    gap(6);
    flow(piecesOf([{ text: 'Sources', bold: true }], 12.5), MARGIN_X, contentW, 18);
    gap(2);
    for (const s of doc.sources) {
      ensure(30);
      const startPage = page;
      const top = y;
      flow(piecesOf([{ text: sourceLine(s) }], 9, { color: INK }), MARGIN_X + 20, contentW - 20, 12.5, { text: `${s.n}`, x: MARGIN_X, font: 'B', size: 9, color: BLUE });
      if (s.url && page === startPage) page.annots.push({ x: MARGIN_X + 20, y: y, w: contentW - 20, h: top - y, url: s.url });
      if (s.excerpt) flow(piecesOf([{ text: `“${s.excerpt.replace(/\s+/g, ' ').slice(0, 500)}”`, italic: true }], 8.5, { color: MUTED }), MARGIN_X + 20, contentW - 20, 11.5);
      if (s.url) {
        const label = winBytes('Play in Fathom');
        ensure(12); y -= 11.5;
        page.ops.push(`BT /FR 8.5 Tf ${BLUE} rg 0 Ts ${MARGIN_X + 20} ${(y + 3).toFixed(2)} Td ${pdfString(label)} Tj ET`);
        page.annots.push({ x: MARGIN_X + 20, y: y + 1, w: width(label, 'R', 8.5), h: 10, url: s.url });
      }
      gap(5);
    }
  }

  // Footer on every page.
  const stamp = `${docDay(now.toISOString())} · from your meetings, by DAVE`;
  pages.forEach((p, i) => {
    const left = winBytes(stamp);
    const right = winBytes(`${i + 1} / ${pages.length}`);
    p.ops.push(`BT /FR 8 Tf ${MUTED} rg 0 Ts ${MARGIN_X} 40 Td ${pdfString(left)} Tj ET`);
    p.ops.push(`BT /FR 8 Tf ${MUTED} rg 0 Ts ${(PAGE_W - MARGIN_X - width(right, 'R', 8)).toFixed(2)} 40 Td ${pdfString(right)} Tj ET`);
  });

  // Objects: 1 catalog, 2 pages, 3..7 fonts, 8 info, then per page: page, content, annots.
  const objects: string[] = [];
  const fontNames: [Font, string][] = [['R', 'Helvetica'], ['B', 'Helvetica-Bold'], ['I', 'Helvetica-Oblique'], ['BI', 'Helvetica-BoldOblique'], ['M', 'Courier']];
  const pageIds: number[] = [];
  let next = 9;
  const pageObjs: { id: number; body: string }[] = [];
  for (const p of pages) {
    const pageId = next++;
    const contentId = next++;
    const stream = deflateSync(Buffer.from(p.ops.join('\n'), 'latin1'));
    const annotIds: number[] = [];
    const annotBodies: { id: number; body: string }[] = [];
    for (const a of p.annots) {
      const id = next++;
      annotIds.push(id);
      annotBodies.push({ id, body: `<< /Type /Annot /Subtype /Link /Rect [${a.x.toFixed(2)} ${a.y.toFixed(2)} ${(a.x + a.w).toFixed(2)} ${(a.y + a.h).toFixed(2)}] /Border [0 0 0] /A << /S /URI /URI ${pdfString(winBytes(a.url))} >> >>` });
    }
    pageIds.push(pageId);
    pageObjs.push({ id: pageId, body: `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] /Resources << /Font << ${fontNames.map(([k], i) => `/F${k} ${3 + i} 0 R`).join(' ')} >> >> /Contents ${contentId} 0 R${annotIds.length ? ` /Annots [${annotIds.map(i => `${i} 0 R`).join(' ')}]` : ''} >>` });
    pageObjs.push({ id: contentId, body: `<< /Length ${stream.length} /Filter /FlateDecode >>\nstream\n${stream.toString('latin1')}\nendstream` });
    pageObjs.push(...annotBodies);
  }
  objects[1] = '<< /Type /Catalog /Pages 2 0 R >>';
  objects[2] = `<< /Type /Pages /Kids [${pageIds.map(i => `${i} 0 R`).join(' ')}] /Count ${pageIds.length} >>`;
  fontNames.forEach(([, name], i) => { objects[3 + i] = `<< /Type /Font /Subtype /Type1 /BaseFont /${name} /Encoding /WinAnsiEncoding >>`; });
  const date = now.toISOString().replace(/[-:T]/g, '').slice(0, 14);
  objects[8] = `<< /Title ${pdfString(winBytes(doc.title))} /Producer (DAVE) /CreationDate (D:${date}Z) >>`;
  for (const o of pageObjs) objects[o.id] = o.body;

  let out = '%PDF-1.4\n%\xe2\xe3\xcf\xd3\n';
  const offsets: number[] = [];
  for (let id = 1; id < objects.length; id++) {
    offsets[id] = Buffer.byteLength(out, 'latin1');
    out += `${id} 0 obj\n${objects[id]}\nendobj\n`;
  }
  const xrefAt = Buffer.byteLength(out, 'latin1');
  out += `xref\n0 ${objects.length}\n0000000000 65535 f \n${offsets.slice(1).map(o => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objects.length} /Root 1 0 R /Info 8 0 R >>\nstartxref\n${xrefAt}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

export { runText };
export type { Block };
