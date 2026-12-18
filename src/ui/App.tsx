import { lazy, Suspense, useEffect, useMemo, useState } from "react";
import { Alert, Stack } from "@mantine/core";
import { CircleAlert as IconInvalid } from "lucide-react";
import { WorkspaceShell } from "./components/WorkspaceShell.tsx";
import { parseRoute } from "./navigation.ts";
import { useVoice, VoiceProvider } from "./voice/VoiceProvider.tsx";
import { VoiceDock } from "./voice/VoiceDock.tsx";
import { DaveLoading } from "./atmosphere/DaveStates.tsx";
import { PortfolioProvider, usePortfolio } from "./channels-store.tsx";
import { sidebarChannels } from "./channels-model.ts";
import { HomeView } from "./sections/home/HomeView.tsx";
import "./channels.css";

const ChannelView = lazy(() => import("./sections/channel/ChannelView.tsx").then(m => ({ default: m.ChannelView })));
const LibraryView = lazy(() => import("./sections/library/LibraryView.tsx").then(m => ({ default: m.LibraryView })));
const SettingsView = lazy(() => import("./sections/settings/SettingsView.tsx").then(m => ({ default: m.SettingsView })));
const VoicePanel = lazy(() => import("./voice/VoicePanel.tsx").then(m => ({ default: m.VoicePanel })));
const TellDave = lazy(() => import("./sections/channel/TellDave.tsx").then(m => ({ default: m.TellDave })));

export function App() {
  return <PortfolioProvider><VoiceProvider><Workspace /></VoiceProvider></PortfolioProvider>;
}

/** Drawer and dock; the full-page panel renders on #voice instead. */
function VoiceLayer({ page }: { page: boolean }) {
  const voice = useVoice();
  if (page) return null;
  // The dock stays mounted (hidden) while the drawer is open, so closing the drawer can return focus to it.
  return <>
    <VoiceDock hidden={voice.open} />
    {voice.open && <Suspense fallback={null}><VoicePanel variant="drawer" /></Suspense>}
  </>;
}

/** Old or empty hashes are replaced (not pushed), so Back never returns to a retired page. */
function canonical(hash: string): string {
  const redirect = parseRoute(hash).redirect;
  if (redirect && redirect !== hash) { window.history.replaceState(window.history.state, "", redirect); return redirect; }
  return hash;
}

function Workspace() {
  const [route, setRoute] = useState(() => canonical(window.location.hash));
  useEffect(() => {
    const navigate = () => setRoute(canonical(window.location.hash));
    window.addEventListener("hashchange", navigate);
    return () => window.removeEventListener("hashchange", navigate);
  }, []);
  const portfolio = usePortfolio();
  const navigation = parseRoute(route);
  const page = navigation.destination;
  const channels = useMemo(() => portfolio.home ? sidebarChannels(portfolio.home.cards) : null, [portfolio.home]);
  const channelName = page === "channel" ? portfolio.home?.cards.find(c => c.channel.id === navigation.channelId)?.channel.name ?? null : null;

  return <WorkspaceShell destination={page} channelId={navigation.channelId} title={channelName} channels={channels}>
    <Stack gap="md">
      {navigation.invalidSelection && <Alert color="orange" icon={<IconInvalid size={18} aria-hidden="true" />} title="This link does not open anything" role="alert">
        It does not identify a channel, meeting or conversation DAVE has. <a href="#home">Open your portfolio</a>.
      </Alert>}
      {page === "home" && <HomeView filters={navigation.filters} />}
      {page === "channel" && navigation.channelId && <Suspense fallback={<DaveLoading line="Opening the channel…" rows={4} />}>
        <ChannelView key={navigation.channelId} channelId={navigation.channelId} view={navigation.view} setup={navigation.setup} />
      </Suspense>}
      {page === "library" && <Suspense fallback={<DaveLoading line="Opening the Library…" />}><LibraryView route={navigation} /></Suspense>}
      {page === "settings" && <Suspense fallback={<DaveLoading line="Opening Settings…" />}><SettingsView section={navigation.settings} /></Suspense>}
      {page === "voice" && <Suspense fallback={<DaveLoading line="Waking DAVE up…" />}>
        <VoicePanel variant="page" />
        <section className="app-panel voice-page-type" aria-label="Type an update instead"><div className="panel-body"><TellDave channelId={null} compact /></div></section>
      </Suspense>}
    </Stack>
    <VoiceLayer page={page === "voice"} />
  </WorkspaceShell>;
}
