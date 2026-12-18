import type { FastifyInstance } from "fastify";
import { retainedIssue } from "../model/task-policy.ts";
import { refresh, presentPortfolio } from "../model/refresh.ts";
import type { AttentionAction } from "../shared/types.ts";
import type { SourcePaths } from "../shared/paths.ts";
import type { Repo } from "../db/repo.ts";
import type { Portfolio } from "../shared/types.ts";

/** In-process portfolio operations for other server modules (voice). Same behaviour as the routes. */
export type PortfolioHelpers = {
  refresh(): Promise<Portfolio>;
  current(): Promise<Portfolio>;
  /** The Inbox is retired (docs/channels.md): always null ("that item is gone"); stored rows are kept untouched. */
  attention(id: string, action: AttentionAction): Portfolio | null;
  /** false when the project is unknown. Records the owner's pin/hide on DAVE's own override row. */
  override(id: string, next: { pinned?: boolean; hidden?: boolean }): boolean;
};

/**
 * The discovery catalog (docs/channels.md): read-only toward the outside world. `/api/portfolio` and `/api/refresh`
 * keep the scan current for choosing channel sources; Today, the Inbox, attention actions, overrides and summary
 * corrections are retired and their routes are gone. Old rows stay in storage untouched.
 */
export function registerRoutes(app: FastifyInstance, paths: SourcePaths, repo: Repo,
  options: { clock?: () => Date; refresh?: typeof refresh } = {}): PortfolioHelpers {
  const clock = options.clock ?? (() => new Date());
  const scan = options.refresh ?? refresh;
  let refreshError: string | undefined;
  let inFlight: Promise<Portfolio> | null = null;
  // A write to our own store invalidates the stored snapshot. Starts dirty so a
  // snapshot persisted by an earlier process is never served stale.
  let dirty = true;
  let localRevision = 0;

  // simplification: single in-process refresh lock; one user, one process.
  const refreshOnce = () => {
    const revision = localRevision;
    inFlight ??= scan(paths, repo, clock()).then((portfolio) => {
      dirty = revision !== localRevision;
      refreshError = undefined;
      return presentPortfolio(portfolio, repo, clock());
    }).catch((error: unknown) => {
      dirty = true;
      refreshError = "Update failed. Showing the last saved snapshot; retry when ready.";
      const previous = repo.latest();
      if (!previous) throw error;
      return { ...presentPortfolio(previous, repo, clock()), stale: true, refreshError };
    }).finally(() => { inFlight = null; });
    return inFlight;
  };

  const stored = () => {
    const latest = repo.latest();
    return latest ? { ...presentPortfolio(latest, repo, clock()), stale: !!refreshError ||
      clock().getTime() - Date.parse(latest.generatedAt) >= 60_000, refreshError } : null;
  };
  const current = async () => {
    const snapshot = stored();
    return dirty || !snapshot || snapshot.stale ? refreshOnce() : snapshot;
  };

  app.get("/api/portfolio", async () => current());
  app.post("/api/refresh", async () => refreshOnce());
  app.get("/api/issues", async () => ({ issues: repo.issues().filter(retainedIssue) }));
  app.get("/api/health", async () => ({ ok: true, appHome: paths.appHome }));

  return {
    refresh: () => refreshOnce(),
    current: async () => {
      const value = await current();
      if (!value) throw new Error("no portfolio snapshot");
      return value;
    },
    attention: () => null,
    override: (id, next) => {
      if (!repo.projects().some((p) => p.id === id)) return false;
      repo.setOverride(id, next, clock().toISOString());
      dirty = true;
      localRevision++;
      return true;
    },
  };
}
