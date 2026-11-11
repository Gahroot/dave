import { useEffect, useState } from "react";
import { parsePrefs, PREFS_KEY, type UiPrefs } from "./model.ts";

const EVENT = "dave:ui-prefs";

export function readPrefs(): UiPrefs {
  try { return parsePrefs(window.localStorage.getItem(PREFS_KEY)); } catch { return parsePrefs(null); }
}

/** UI preference only (never data): stored in localStorage and broadcast to every listener. */
export function writePrefs(next: UiPrefs): void {
  try { window.localStorage.setItem(PREFS_KEY, JSON.stringify(next)); } catch { /* private mode: keep for this page only */ }
  window.dispatchEvent(new CustomEvent<UiPrefs>(EVENT, { detail: next }));
}

export function useUiPrefs(): UiPrefs {
  const [prefs, setPrefs] = useState(readPrefs);
  useEffect(() => {
    const onChange = (e: Event) => setPrefs((e as CustomEvent<UiPrefs>).detail);
    const onStorage = (e: StorageEvent) => { if (e.key === PREFS_KEY) setPrefs(readPrefs()); };
    window.addEventListener(EVENT, onChange);
    window.addEventListener("storage", onStorage);
    return () => { window.removeEventListener(EVENT, onChange); window.removeEventListener("storage", onStorage); };
  }, []);
  return prefs;
}

export function reducedMotion(): boolean {
  return window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
}

/** Full motion only when the OS allows it and the owner has not picked calm. */
export function motionAllowed(prefs: UiPrefs = readPrefs()): boolean {
  return prefs.motion === "full" && !reducedMotion();
}
