import { useEffect, useState } from "react";
import { DaveMascot } from "../mascot/DaveMascot.tsx";
import type { DaveMood } from "../mascot/types.ts";
import { CELEBRATE_EVENT } from "./celebrate.ts";
import { firstName, greetingFor, restingLine, restingMood } from "./model.ts";
import { useUiPrefs } from "./prefs.ts";

const IDLE_MS = 45_000;

/** DAVE in the sidebar: greets by time of day, follows the pointer, cheers when work gets done, naps when you're away. */
export function ShellBuddy({ now = () => new Date() }: { now?: () => Date }) {
  const prefs = useUiPrefs();
  const [hour, setHour] = useState(() => now().getHours());
  const [name, setName] = useState<string | null>(null);
  const [cheer, setCheer] = useState(false);
  const [awake, setAwake] = useState(true);
  useEffect(() => {
    const abort = new AbortController();
    fetch("/api/meetings/status", { signal: abort.signal })
      .then(r => r.ok ? r.json() as Promise<{ settings?: { nameAliases?: string[] } }> : null)
      .then(v => { if (v) setName(firstName(v.settings?.nameAliases)); })
      .catch(() => undefined);
    const tick = window.setInterval(() => setHour(now().getHours()), 5 * 60_000);
    return () => { abort.abort(); window.clearInterval(tick); };
  }, [now]);
  useEffect(() => {
    let off = 0;
    const on = () => { setCheer(true); window.clearTimeout(off); off = window.setTimeout(() => setCheer(false), 2400); };
    window.addEventListener(CELEBRATE_EVENT, on);
    return () => { window.removeEventListener(CELEBRATE_EVENT, on); window.clearTimeout(off); };
  }, []);
  // Stop animating after a quiet spell (no idle rAF loop); any pointer or key wakes DAVE again.
  useEffect(() => {
    let timer = window.setTimeout(() => setAwake(false), IDLE_MS);
    let last = 0;
    const wake = (e: Event) => {
      if (e.timeStamp - last < 500) return;
      last = e.timeStamp;
      setAwake(true); window.clearTimeout(timer); timer = window.setTimeout(() => setAwake(false), IDLE_MS);
    };
    window.addEventListener("pointermove", wake, { passive: true });
    window.addEventListener("keydown", wake);
    return () => { window.clearTimeout(timer); window.removeEventListener("pointermove", wake); window.removeEventListener("keydown", wake); };
  }, []);
  const mood: DaveMood = cheer ? "happy" : restingMood(hour);
  return <div className="shell-buddy" data-mood={mood}>
    <DaveMascot mood={mood} theme="light" size={44} still={prefs.motion === "calm" || (!awake && !cheer)} onPoke={() => { setCheer(true); window.setTimeout(() => setCheer(false), 1600); }} label={`DAVE is ${cheer ? "happy" : mood === "sleepy" ? "resting" : "ready"}. Poke him.`} />
    <div className="shell-buddy-text"><strong>{greetingFor(hour, name)}</strong><span>{cheer ? "Nice one!" : restingLine(hour)}</span></div>
  </div>;
}
