import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { PortfolioHome } from "../channels/types.ts";
import { DATA_CHANGED_EVENT, type DataChangedDetail } from "../voice/types.ts";
import { channelsApi } from "./channels-api.ts";

/**
 * One owner for the portfolio read, shared by the sidebar and the home page so both always show the same order.
 * No polling: it reloads when the owner acts, when DAVE reports a portfolio change, or on Refresh.
 */
export type PortfolioStore = {
  home: PortfolioHome | null;
  error: string | null;
  loading: boolean;
  reload: () => Promise<void>;
  /** Replace with a fresher copy returned by a write (order, pin, pause...). */
  set: (home: PortfolioHome) => void;
};

const Context = createContext<PortfolioStore | null>(null);

export function PortfolioProvider({ children }: { children: ReactNode }) {
  const [home, setHome] = useState<PortfolioHome | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const current = useRef<AbortController | null>(null);
  const reload = useCallback(async () => {
    current.current?.abort();
    const ac = new AbortController();
    current.current = ac;
    setLoading(true);
    try { const next = await channelsApi.home(ac.signal); if (!ac.signal.aborted) { setHome(next); setError(null); } }
    catch (e) { if (!ac.signal.aborted) setError(e instanceof Error ? e.message : "Could not load your channels."); }
    finally { if (current.current === ac) setLoading(false); }
  }, []);
  useEffect(() => {
    void reload();
    const onChanged = (event: Event) => {
      const detail = (event as CustomEvent<DataChangedDetail | undefined>).detail;
      if (!detail || detail.scopes.includes("portfolio")) void reload();
    };
    window.addEventListener(DATA_CHANGED_EVENT, onChanged);
    return () => { current.current?.abort(); window.removeEventListener(DATA_CHANGED_EVENT, onChanged); };
  }, [reload]);
  const value = useMemo<PortfolioStore>(() => ({ home, error, loading, reload, set: (next) => { setHome(next); setError(null); } }), [home, error, loading, reload]);
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

export function usePortfolio(): PortfolioStore {
  const value = useContext(Context);
  if (!value) throw new Error("usePortfolio must be used inside PortfolioProvider");
  return value;
}

/** For providers that sit beside the portfolio (voice): null outside it. */
export function usePortfolioOptional(): PortfolioStore | null { return useContext(Context); }

/** Tell the sidebar and home that something about the portfolio changed (name, pin, state...). */
export function portfolioChanged(): void {
  window.dispatchEvent(new CustomEvent<DataChangedDetail>(DATA_CHANGED_EVENT, { detail: { scopes: ["portfolio"] } }));
}
