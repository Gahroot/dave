import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ActionIcon, Drawer } from "@mantine/core";
import { Inbox, Folder, Target, Handshake, Plug, Activity, Menu, AudioLines, Eraser, MessagesSquare } from "lucide-react";
import { routeLink, type Destination } from "../navigation.ts";
import { ShellBuddy } from "../atmosphere/ShellBuddy.tsx";
import { Celebration } from "../atmosphere/Celebration.tsx";
import { SettingsMenu } from "../atmosphere/SettingsMenu.tsx";
import { useUiPrefs } from "../atmosphere/prefs.ts";

const destinations = [
  { id: "focus", label: "Focus", icon: Target },
  { id: "queue", label: "Inbox", icon: Inbox },
  { id: "projects", label: "Projects", icon: Folder },
  { id: "meetings", label: "Meetings", icon: Handshake },
  { id: "ask", label: "Ask meetings", icon: MessagesSquare },
  { id: "cleanup", label: "Clean up", icon: Eraser },
  { id: "voice", label: "Talk to DAVE", icon: AudioLines },
  { id: "connections", label: "Connections", icon: Plug },
  { id: "issues", label: "Diagnostics", icon: Activity },
] as const;

/** The highlight behind the current link glides between links instead of jumping. */
function NavIndicator({ destination }: { destination: Destination }) {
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
  }, [destination]);
  return <span ref={self} className="workspace-nav-indicator" aria-hidden="true" hidden={!box} style={box ? { transform: `translateY(${box.top}px)`, height: box.height } : undefined} />;
}

export function WorkspaceShell({ destination, actions, children, cleanupCount = null }: { destination: Destination; actions: ReactNode; children: ReactNode; cleanupCount?: number | null }) {
  const [opened, setOpened] = useState(false);
  const prefs = useUiPrefs();
  const main = useRef<HTMLElement | null>(null);
  useEffect(() => { const close = () => setOpened(false); window.addEventListener("hashchange", close); return () => window.removeEventListener("hashchange", close); }, []);
  useEffect(() => { document.title = `${destinations.find(d => d.id === destination)?.label ?? "Agent desk"} · DAVE`; }, [destination]);
  useEffect(() => { document.documentElement.dataset.motion = prefs.motion; }, [prefs.motion]);
  // Ambient motion rests while the tab is hidden.
  useEffect(() => {
    const sync = () => { document.documentElement.dataset.pageHidden = String(document.visibilityState === "hidden"); };
    sync(); document.addEventListener("visibilitychange", sync);
    return () => document.removeEventListener("visibilitychange", sync);
  }, []);
  // Page enter: replay a short rise on the existing content (no remount, so drafts stay put). Removed once played.
  useEffect(() => {
    const el = main.current;
    if (!el) return;
    el.classList.remove("is-entering");
    void el.offsetWidth;
    el.classList.add("is-entering");
    const done = window.setTimeout(() => el.classList.remove("is-entering"), 900);
    return () => window.clearTimeout(done);
  }, [destination]);
  const navigation = (side: boolean) => <nav aria-label="Main" className="workspace-nav">{side && <NavIndicator destination={destination} />}{destinations.map(({ id, label, icon: Icon }) => <a key={id} href={routeLink(id)} className={`workspace-nav-link${id === "connections" ? " secondary-nav" : ""}`} aria-current={destination === id ? "page" : undefined} onClick={() => setOpened(false)}><Icon size={18} aria-hidden="true" />{label}{id === "cleanup" && !!cleanupCount && <span className="workspace-nav-count" key={cleanupCount}><span aria-hidden="true">{cleanupCount}</span><span className="visually-hidden">, {cleanupCount === 1 ? "1 item" : `${cleanupCount} items`} to clean up</span></span>}</a>)}</nav>;
  return <div className="workspace-shell">
    <a className="skip-link" href="#main-content" onClick={e => { e.preventDefault(); document.getElementById("main-content")?.focus(); }}>Skip to content</a>
    <aside className="workspace-sidebar"><a className="workspace-brand" href="#focus"><span className="workspace-brand-dot" aria-hidden="true" />DAVE</a><ShellBuddy />{navigation(true)}</aside>
    <div className="workspace-body">
      <div className="workspace-ambient" aria-hidden="true" />
      <header className="workspace-header"><span className="workspace-breadcrumb">Workspace <span>/</span> {destinations.find(item => item.id === destination)?.label ?? "Agent desk"}</span><div className="mobile-navigation"><ActionIcon className="mobile-menu-button" variant="subtle" color="dark" size={44} radius="md" aria-label="Menu" aria-expanded={opened} onClick={() => setOpened(true)}><Menu size={22} strokeWidth={2} aria-hidden="true" /></ActionIcon><strong className="mobile-brand">DAVE</strong></div>{actions}<SettingsMenu /></header>
      <main id="main-content" ref={main} tabIndex={-1} className="workspace-content">{children}</main>
    </div>
    <Drawer opened={opened} onClose={() => setOpened(false)} title="DAVE navigation" size="xs">{navigation(false)}</Drawer>
    <Celebration />
  </div>;
}
