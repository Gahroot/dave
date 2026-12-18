import { memo, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Popover, Text } from "@mantine/core";
import { Clock, Play } from "lucide-react";
import type { AskSource } from "../../../ask/types.ts";
import { isFathomUrl, meetingDay, parseInline, splitMarkdownBlocks, type MdBlock } from "../../ask-model.ts";
import { Avatar } from "./Atmosphere.tsx";

/** Reveals streamed text smoothly: drains the backlog over ~250 ms, re-rendering at most every ~33 ms. */
export function useSmoothText(target: string, streaming: boolean): string {
  const [shown, setShown] = useState(target);
  const state = useRef({ len: target.length, lastRender: 0, target });
  state.current.target = target;
  useEffect(() => {
    if (!streaming) { state.current.len = target.length; setShown(target); return; }
    if (state.current.len > target.length) state.current.len = 0;
    let frame = 0;
    const tick = (now: number) => {
      const s = state.current;
      const backlog = s.target.length - s.len;
      if (backlog > 0) {
        s.len += Math.max(1, Math.ceil(backlog / (250 / 16.7)));
        if (now - s.lastRender >= 33) { s.lastRender = now; setShown(s.target.slice(0, s.len)); }
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [streaming, target]);
  return streaming ? shown : target;
}

function SourceCard({ source }: { source: AskSource }) {
  return <div className="ask-source-card">
    <div className="ask-source-card-head">
      <span className="ask-source-ref" aria-hidden="true">{source.ref.slice(1)}</span>
      <div><Text size="sm" fw={650} lh={1.25}>{source.meetingTitle}</Text><Text size="xs" c="dimmed">{meetingDay(source.meetingAt)}</Text></div>
    </div>
    <div className="ask-source-who">
      {source.speaker && <><Avatar name={source.speaker} size={20} /><span>{source.speaker}</span></>}
      <span className="ask-source-time"><Clock size={11} aria-hidden="true" /> {source.time}</span>
    </div>
    <Text size="sm" className="ask-source-excerpt">“{source.excerpt}”</Text>
    {isFathomUrl(source.url) && <a href={source.url} target="_blank" rel="noopener noreferrer" className="ask-source-link"><Play size={12} aria-hidden="true" /> Play in Fathom</a>}
  </div>;
}

export function CiteChip({ refId, source }: { refId: string; source: AskSource | undefined }) {
  const [opened, setOpened] = useState(false);
  if (!source) return <span className="ask-cite ask-cite-missing" title="Source not available">{refId}</span>;
  return <Popover opened={opened} onChange={setOpened} width={340} position="top" withArrow shadow="lg" radius="md" transitionProps={{ transition: "pop", duration: 140 }}>
    <Popover.Target>
      <button type="button" className="ask-cite" aria-label={`Source ${refId}: ${source.meetingTitle}`} aria-expanded={opened} onClick={() => setOpened(o => !o)} onMouseEnter={() => setOpened(true)} onMouseLeave={() => setOpened(false)}>{refId.slice(1)}</button>
    </Popover.Target>
    <Popover.Dropdown className="ask-source-pop" onMouseEnter={() => setOpened(true)} onMouseLeave={() => setOpened(false)}><SourceCard source={source} /></Popover.Dropdown>
  </Popover>;
}

export { SourceCard };

/** Plain text, or (while streaming) one span per word so new words fade in; earlier words keep their keys and never re-animate. */
function Words({ text, fade, k }: { text: string; fade: boolean; k: number }): ReactNode {
  if (!fade) return <span>{text}</span>;
  return text.split(/(\s+)/).map((w, j) => /^\s*$/.test(w) ? w : <span key={`${k}-${j}`} className="ask-word">{w}</span>);
}

function Inline({ text, sources, fade = false }: { text: string; sources: ReadonlyMap<string, AskSource>; fade?: boolean }): ReactNode {
  return parseInline(text).map((t, i) => {
    if (t.type === "cite") return <span key={i} className="ask-cites">{t.refs.map(r => <CiteChip key={r} refId={r} source={sources.get(r)} />)}</span>;
    if (t.type === "bold") return <strong key={i}>{t.text}</strong>;
    if (t.type === "italic") return <em key={i}>{t.text}</em>;
    if (t.type === "code") return <code key={i}>{t.text}</code>;
    return <Words key={i} k={i} text={t.text} fade={fade} />;
  });
}

const Caret = () => <span className="ask-caret" aria-hidden="true" />;

const Block = memo(function Block({ block, sources, live }: { block: MdBlock; sources: ReadonlyMap<string, AskSource>; live: boolean }) {
  if (block.type === "heading") { const H = `h${Math.min(6, block.level + 2)}` as "h3"; return <H className="ask-md-heading"><Inline text={block.text} sources={sources} fade={live} />{live && <Caret />}</H>; }
  if (block.type === "table") return <div className="ask-md-table"><table>
    <thead><tr>{block.header.map((c, i) => <th key={i}><Inline text={c} sources={sources} /></th>)}</tr></thead>
    <tbody>{block.rows.map((r, i) => <tr key={i}>{block.header.map((_, j) => <td key={j}><Inline text={r[j] ?? ""} sources={sources} fade={live && i === block.rows.length - 1} /></td>)}</tr>)}</tbody>
  </table>{live && <Caret />}</div>;
  if (block.type === "code") return <pre className="ask-md-code"><code>{block.text}</code>{live && <Caret />}</pre>;
  if (block.type === "list") { const L = block.ordered ? "ol" : "ul"; return <L>{block.items.map((item, i) => { const last = live && i === block.items.length - 1; return <li key={i}><Inline text={item} sources={sources} fade={last} />{last && <Caret />}</li>; })}</L>; }
  return <p><Inline text={block.text} sources={sources} fade={live} />{live && <Caret />}</p>;
}, (a, b) => a.sources === b.sources && a.live === b.live && JSON.stringify(a.block) === JSON.stringify(b.block));

/** Tiny safe markdown: React elements only, never raw HTML. While `streaming`, the last block fades new words in and shows a caret. */
export function AskMarkdown({ text, sources, streaming = false }: { text: string; sources: readonly AskSource[]; streaming?: boolean }) {
  const map = useMemo(() => new Map(sources.map(s => [s.ref, s])), [sources]);
  const blocks = useMemo(() => splitMarkdownBlocks(text), [text]);
  return <div className="ask-md">{blocks.map((b, i) => <Block key={i} block={b} sources={map} live={streaming && i === blocks.length - 1} />)}</div>;
}
