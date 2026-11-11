import type { ReactNode } from "react";
import { DaveMascot } from "../mascot/DaveMascot.tsx";
import type { DaveMood } from "../mascot/types.ts";

/** Skeleton shimmer plus one DAVE line, in place of bare "Loading…" text. */
export function DaveLoading({ line, rows = 3 }: { line: string; rows?: number }) {
  return <div className="dave-loading" role="status">
    <div className="dave-loading-head"><DaveMascot mood="thinking" theme="light" size={32} label="DAVE is thinking" /><span>{line}</span></div>
    <div className="dave-skeleton" aria-hidden="true">{Array.from({ length: rows }, (_, i) => <span key={i} className="dave-skeleton-line" style={{ width: `${92 - i * 14}%` }} />)}</div>
  </div>;
}

/** A still DAVE face for empty and error states: one painted frame, no animation loop. */
export function DaveFace({ mood, size = 44 }: { mood: DaveMood; size?: number }) {
  return <span className="dave-face" aria-hidden="true"><DaveMascot mood={mood} theme="light" size={size} still /></span>;
}

export function DaveOops({ title, children }: { title: string; children?: ReactNode }) {
  return <div className="dave-oops" role="alert"><DaveFace mood="oops" size={36} /><div><strong>{title}</strong>{children && <div>{children}</div>}</div></div>;
}
