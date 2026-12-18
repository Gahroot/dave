import { useEffect, useState } from "react";
import { Alert, Stack } from "@mantine/core";
import type { Portfolio } from "../../../shared/types.ts";
import { settingsLink, type SettingsSection } from "../../navigation.ts";
import { ConnectionsView } from "../ConnectionsView.tsx";
import { Issues } from "../Issues.tsx";
import { DaveLoading } from "../../atmosphere/DaveStates.tsx";

/** Connections (OpenAI, Fathom, GitHub, phone pairing, models) and source diagnostics. Nothing here creates work. */
export function SettingsView({ section }: { section: SettingsSection }) {
  return <Stack gap="md">
    <nav className="workspace-filter" aria-label="Settings sections">
      <a href={settingsLink("connections")} aria-current={section === "connections" ? "true" : undefined}>Connections and models</a>
      <a href={settingsLink("diagnostics")} aria-current={section === "diagnostics" ? "true" : undefined}>Diagnostics</a>
    </nav>
    {section === "connections" ? <ConnectionsView /> : <Diagnostics />}
  </Stack>;
}

function Diagnostics() {
  const [portfolio, setPortfolio] = useState<Portfolio | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    const ac = new AbortController();
    fetch("/api/portfolio", { signal: AbortSignal.any([ac.signal, AbortSignal.timeout(30_000)]), cache: "no-store" })
      .then(async r => { if (!r.ok) throw new Error(`Diagnostics unavailable (${r.status}). Retry when ready.`); setPortfolio(await r.json() as Portfolio); })
      .catch((e: unknown) => { if (!ac.signal.aborted) setError(e instanceof Error ? e.message : "Diagnostics unavailable."); });
    return () => ac.abort();
  }, []);
  if (error) return <Alert color="red" title="Diagnostics unavailable" role="alert">{error}</Alert>;
  if (!portfolio) return <DaveLoading line="Reading source health…" />;
  return <Issues issues={portfolio.issues} coverage={portfolio.coverage} />;
}
