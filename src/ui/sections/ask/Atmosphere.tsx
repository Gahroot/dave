import { lazy, Suspense, useEffect, useState, type ReactNode } from "react";
import { useComputedColorScheme } from "@mantine/core";
import { avatarHue, personInitials } from "../../ask-model.ts";
import type { DaveMood } from "../../mascot/types.ts";
import "./ask.css";

const DaveMascot = lazy(() => import("../../mascot/DaveMascot.tsx").then(m => ({ default: m.DaveMascot })));

/** Coloured initials. Decorative when a visible name sits next to it (default). */
export function Avatar({ name, seed, size = 24, label }: { name: string; seed?: string; size?: number; label?: string }) {
  return <span className="ask-avatar" data-hue={avatarHue(seed ?? name)} style={{ width: size, height: size, fontSize: Math.round(size * 0.42) }}
    {...(label ? { role: "img", "aria-label": label } : { "aria-hidden": true })}>{personInitials(name)}</span>;
}

/** Overlapping avatars with a "+3" tail; the names are in the accessible label. */
export function AvatarStack({ faces, more, size = 24 }: { faces: { key: string; name: string }[]; more: number; size?: number }) {
  if (!faces.length) return null;
  const label = `With ${faces.map(f => f.name).join(", ")}${more ? ` and ${more} more` : ""}`;
  return <span className="ask-avatar-stack" role="img" aria-label={label} title={label}>
    {faces.map(f => <Avatar key={f.key} name={f.name} seed={f.key} size={size} />)}
    {more > 0 && <span className="ask-avatar ask-avatar-more" aria-hidden="true" style={{ width: size, height: size, fontSize: Math.round(size * 0.4) }}>+{more}</span>}
  </span>;
}

/**
 * The LED mascot, lazy loaded. `still` paints one frame (no animation loop); `settleMs` animates briefly
 * (a greeting, a happy bounce) and then goes still, so nothing keeps running while DAVE just waits.
 * Pass label="" when nearby text already says what DAVE is doing.
 */
export function DaveBuddy({ mood, size, label, className, still = false, settleMs }: { mood: DaveMood; size: number; label?: string; className?: string; still?: boolean; settleMs?: number }) {
  const scheme = useComputedColorScheme("light");
  const [settled, setSettled] = useState(false);
  useEffect(() => {
    setSettled(false);
    if (settleMs === undefined) return;
    const t = window.setTimeout(() => setSettled(true), settleMs);
    return () => window.clearTimeout(t);
  }, [settleMs, mood]);
  return <span className={`dave-buddy ${className ?? ""}`} style={{ width: size, height: size }} data-mood={mood} {...(label === "" ? { "aria-hidden": true } : {})}>
    <Suspense fallback={<DaveDot size={size} />}><DaveMascot mood={mood} size={size} still={still || settled} theme={scheme === "dark" ? "dark" : "light"} {...(label ? { label } : {})} /></Suspense>
  </span>;
}

/** Static, zero-cost stand-in for DAVE beside older answers: a glowing LED face, no animation loop. */
export function DaveDot({ size = 28, tone }: { size?: number; tone?: "oops" }) {
  return <span className="dave-dot" data-tone={tone} aria-hidden="true" style={{ width: size, height: size }}><i /><i /></span>;
}

/** A short "nice, that's done" moment: DAVE happy, a few sparks, then gone. Shown only after a real confirmed change. */
export function Celebration({ message, onDone, ms = 3200 }: { message: string; onDone: () => void; ms?: number }) {
  useEffect(() => { const t = window.setTimeout(onDone, ms); return () => window.clearTimeout(t); }, [message, onDone, ms]);
  return <div className="mt-celebrate" role="status">
    <span className="mt-celebrate-sparks" aria-hidden="true">{Array.from({ length: 8 }, (_, i) => <i key={i} style={{ ["--k" as string]: i }} />)}</span>
    <DaveBuddy mood="happy" size={56} label="" settleMs={ms} />
    <span className="mt-celebrate-text">{message}</span>
  </div>;
}

/** Friendly loading/empty block with DAVE. Decorative mascot; the title carries the meaning. */
export function DaveNote({ mood, title, children, live = false }: { mood: DaveMood; title: string; children?: ReactNode; live?: boolean }) {
  return <div className="mt-note" {...(live ? { role: "status" } : {})}>
    <DaveBuddy mood={mood} size={72} label="" settleMs={live ? undefined : 2500} still={false} />
    <div><strong>{title}</strong>{children && <p>{children}</p>}</div>
  </div>;
}
