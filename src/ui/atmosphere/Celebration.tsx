import { useEffect, useRef, useState } from "react";
import { DaveMascot } from "../mascot/DaveMascot.tsx";
import { playChime } from "../voice/sounds.ts";
import { CELEBRATE_EVENT, type CelebrateDetail } from "./celebrate.ts";
import { celebrationLine, MOTION } from "./model.ts";
import { motionAllowed, readPrefs } from "./prefs.ts";

const COLORS = ["#f59f00", "#2f9e44", "#1859b7", "#7048e8", "#e8590c"] as const;

/** A one-shot sparkle burst on a canvas. Runs ~1s of rAF, then stops; never loops when idle. */
function burst(canvas: HTMLCanvasElement): () => void {
  const ctx = canvas.getContext("2d");
  if (!ctx) return () => undefined;
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth, h = canvas.clientHeight;
  canvas.width = w * dpr; canvas.height = h * dpr;
  ctx.scale(dpr, dpr);
  const parts = Array.from({ length: 28 }, (_, i) => {
    const a = (i / 28) * Math.PI * 2;
    const v = 90 + (i * 37 % 70);
    return { x: w / 2, y: h * 0.6, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 120, r: 2 + (i % 3), c: COLORS[i % COLORS.length] ?? "#1859b7", spin: i % 2 };
  });
  let raf = 0, start = 0;
  const frame = (now: number) => {
    if (!start) start = now;
    const t = (now - start) / 1000;
    ctx.clearRect(0, 0, w, h);
    const life = 1 - t / (MOTION.celebrate / 1000);
    if (life <= 0) { raf = 0; return; }
    for (const p of parts) {
      const x = p.x + p.vx * t, y = p.y + p.vy * t + 260 * t * t;
      ctx.globalAlpha = Math.min(1, life * 1.5);
      ctx.fillStyle = p.c;
      if (p.spin) { ctx.fillRect(x - p.r, y - p.r / 2, p.r * 2, p.r); }
      else { ctx.beginPath(); ctx.arc(x, y, p.r, 0, Math.PI * 2); ctx.fill(); }
    }
    raf = requestAnimationFrame(frame);
  };
  raf = requestAnimationFrame(frame);
  return () => { if (raf) cancelAnimationFrame(raf); };
}

/** Listens for celebrate() and shows DAVE's happy toast. Decorative: pages keep their own status lines and Undo. */
export function Celebration() {
  const [shown, setShown] = useState<{ line: string; n: number } | null>(null);
  const canvas = useRef<HTMLCanvasElement | null>(null);
  const count = useRef(0);
  useEffect(() => {
    let hide = 0;
    const on = (e: Event) => {
      const d = (e as CustomEvent<CelebrateDetail>).detail;
      count.current += 1;
      setShown({ line: d.line ?? celebrationLine(d.kind, count.current), n: count.current });
      playChime("done", readPrefs().sounds);
      window.clearTimeout(hide);
      hide = window.setTimeout(() => setShown(null), 2600);
    };
    window.addEventListener(CELEBRATE_EVENT, on);
    return () => { window.removeEventListener(CELEBRATE_EVENT, on); window.clearTimeout(hide); };
  }, []);
  useEffect(() => {
    if (!shown || !canvas.current || !motionAllowed()) return;
    return burst(canvas.current);
  }, [shown]);
  if (!shown) return null;
  return <div className="dave-celebration" key={shown.n} aria-hidden="true">
    <canvas ref={canvas} className="dave-celebration-burst" />
    <DaveMascot mood="happy" theme="dark" size={40} still={!motionAllowed()} />
    <span>{shown.line}</span>
  </div>;
}
