import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ActionIcon, Drawer } from "@mantine/core";
import { AudioLines, Hash, Library, Menu, Pause, Pin, Settings } from "lucide-react";
import { channelLink, type Destination } from "../navigation.ts";
import { ShellBuddy } from "../atmosphere/ShellBuddy.tsx";
import { Celebration } from "../atmosphere/Celebration.tsx";
import { SettingsMenu } from "../atmosphere/SettingsMenu.tsx";
import { useUiPrefs } from "../atmosphere/prefs.ts";

export type ShellChannel = { id: string; name: string; pinned: boolean; paused: boolean };
const LABELS: Record<Destination, string> = { home: "Portfolio", channel: "Channel", library: "Library", voice: "Talk to DAVE", settings: "Settings" };
const BOTTOM = [
  { id: "library", label: "Library", icon: Library },
  { id: "voice", label: "Talk to DAVE", icon: AudioLines },
  { id: "settings", label: "Settings", icon: Settings },
] as const;

/** The highlight behind the current link glides between links instead of jumping. */
function NavIndicator({ current }: { current: string }) {
  const self = useRef<HTMLSpanElement | null>(null);
  const [box, setBox] = useState<{ top: number; height: number } | null>(null);
  useLayoutEffect(() => {
    const measure = () => {
      const link = self.current?.parentElement?.querySelector<HTMLElement>('.workspace-nav-link[aria-current="page"]');
      setBox(link ? { top: link.offsetTop, height: link.offsetHeight } : null);
    };
    measure();
    const parent = self.current?.parentElement;
    const ro = typeof ResizeObserver === "function" && parent ? new ResizeObserver(measure) : null;
    if (ro && parent) ro.observe(parent);
    return () => ro?.disconnect();
  }, [current]);
  return <span ref={self} className="workspace-nav-indicator" aria-hidden="true" hidden={!box} style={box ? { transform: `translateY(${box.top}px)`, height: box.height } : undefined} />;
}

/**
 * Navigation: the portfolio's channels themselves (pinned first, then the owner's order) under "Portfolio", then
 * Library, Talk to DAVE and Settings. No counts or badges: the sidebar shows where to go, not what is owed.
 */
export function WorkspaceShell({ destination, channelId = null, title = null, channels, actions, children }: {
  destination: Destination; channelId?: string | null; title?: string | null; channels: readonly ShellChannel[] | null; actions?: ReactNode; children: ReactNode;
}) {
  const [opened, setOpened] = useState(false);
  const prefs = useUiPrefs();
  const main = useRef<HTMLElement | null>(null);
  const label = title ?? LABELS[destination];
  useEffect(() => { const close = () => setOpened(false); window.addEventListener("hashchange", close); return () => window.removeEventListener("hashchange", close); }, []);
  useEffect(() => { document.title = `${label}, DAVE`; }, [label]);
  useEffect(() => { document.documentElement.dataset.motion = prefs.motion; }, [prefs.motion]);
  // Ambient motion rests while the tab is hidden.
  useEffect(() => {
    const sync = () => { document.documentElement.dataset.pageHidden = String(document.visibilityState === "hidden"); };
    sync(); document.addEventListener("visibilitychange", sync);
    return () => document.removeEventListener("visibilitychange", sync);
  }, []);
  const current = destination === "channel" ? `channel:${channelId ?? ""}` : destination;
  const close = () => setOpened(false);
  const navigation = (side: boolean) => <nav aria-label="Main" className="workspace-nav">{side && <NavIndicator current={current} />}
    <a href="#home" className="workspace-nav-link nav-portfolio" aria-current={destination === "home" ? "page" : undefined} onClick={close}><Hash size={18} aria-hidden="true" />Portfolio</a>
    {channels && channels.length > 0 && <ul className="nav-channels" aria-label="Your channels">{channels.map(c => <li key={c.id}>
      <a href={channelLink(c.id)} className={`workspace-nav-link nav-channel${c.paused ? " is-paused" : ""}`} aria-current={destination === "channel" && channelId === c.id ? "page" : undefined} onClick={close}>
        <span className="nav-channel-name">{c.name}</span>
        {c.pinned && <Pin size={13} aria-label="Pinned" className="nav-channel-mark" />}
        {c.paused && <Pause size={13} aria-label="Paused" className="nav-channel-mark" />}
      </a></li>)}</ul>}
    <div className="nav-section" aria-hidden="true" />
    {BOTTOM.map(({ id, label: name, icon: Icon }) => <a key={id} href={`#${id}`} className="workspace-nav-link" aria-current={destination === id ? "page" : undefined} onClick={close}><Icon size={18} aria-hidden="true" />{name}</a>)}
  </nav>;
  return <div className="workspace-shell" data-page={destination}>
    <a className="skip-link" href="#main-content" onClick={e => { e.preventDefault(); document.getElementById("main-content")?.focus(); }}>Skip to content</a>
    <aside className="workspace-sidebar"><a className="workspace-brand" href="#home"><img className="workspace-brand-logo" src="/dave.svg" alt="" width={36} height={36} />DAVE</a>{navigation(true)}<ShellBuddy /></aside>
    <div className="workspace-body">
      <header className="workspace-header"><span className="workspace-breadcrumb">DAVE <span>/</span> {label}</span><div className="mobile-navigation"><ActionIcon className="mobile-menu-button" variant="subtle" color="dark" size={44} radius="md" aria-label="Menu" aria-expanded={opened} onClick={() => setOpened(true)}><Menu size={22} strokeWidth={2} aria-hidden="true" /></ActionIcon><strong className="mobile-brand"><img className="workspace-brand-logo" src="/dave.svg" alt="" width={24} height={24} />DAVE</strong></div>{actions}<SettingsMenu /></header>
      <main id="main-content" ref={main} tabIndex={-1} className="workspace-content">{children}</main>
    </div>
    <Drawer opened={opened} onClose={() => setOpened(false)} title="DAVE navigation" size="xs">{navigation(false)}</Drawer>
    <Celebration />
  </div>;
}
