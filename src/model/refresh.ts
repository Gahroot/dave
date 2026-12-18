import { retainedIssue, retainedProject, retainedSummary, SUMMARY_POLICY } from "./task-policy.ts";
import { ezbossLinksDiscovery } from "../adapters/discovery-ezboss-links.ts";
import { ezcoderDiscovery } from "../adapters/discovery-ezcoder.ts";
import { pew2Discovery } from "../adapters/discovery-pew2.ts";
import { ezbossAgentState } from "../adapters/agent-ezboss.ts";
import { gitAdapter } from "../adapters/git.ts";
import { readOnlyFs } from "../adapters/read-only-fs.ts";
import { canonicalPath } from "../core/canonical-path.ts";
import { buildPortfolio } from "./build.ts";
import type { SourcePaths } from "../shared/paths.ts";
import type { Repo } from "../db/repo.ts";
import type { Portfolio, PortfolioProject } from "../shared/types.ts";

const byName = (a: PortfolioProject, b: PortfolioProject) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id);

/**
 * The discovery catalog as the owner sees it (docs/channels.md). `active` = projects selected in a channel, `other` =
 * every other visible project, `hidden` = hidden by an old override. All sorted by name: activity ranking never decides
 * what appears or in which order. Today and the Inbox are retired and stay empty; their stored rows are kept untouched.
 */
export function presentPortfolio(portfolio: Portfolio, repo: Repo, now: Date): Portfolio {
  const clean = [...portfolio.active, ...portfolio.other, ...portfolio.hidden].map((p) => {
    const saved = repo.summary(p.id);
    return retainedProject({ ...p, override: repo.override(p.id) }, now,
      retainedSummary(saved?.summary ?? p.summary, saved?.fingerprint.startsWith(SUMMARY_POLICY)));
  });
  const selected = new Set(repo.channelProjectIds());
  const visible = clean.filter((p) => !p.override.hidden);
  const active = visible.filter((p) => selected.has(p.id)).sort(byName);
  const other = visible.filter((p) => !selected.has(p.id)).sort(byName);
  const hidden = clean.filter((p) => p.override.hidden).sort(byName);
  const { history: _history, remainingCount: _remaining, newCount: _new, ...rest } = portfolio;
  return { ...rest, active, other, hidden, issues: portfolio.issues.filter(retainedIssue),
    coverage: portfolio.coverage ? { ...portfolio.coverage, waitingOutsideCap: 0 } : undefined, inbox: [], today: [] };
}

/** EZBoss plan tasks reference link names; build name → canonical path up front. */
async function linkNameMap(paths: SourcePaths): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  try {
    const file = await readOnlyFs.readJson<{ projects?: unknown }>(paths.ezboss.links);
    for (const p of (file?.projects ?? []) as { name?: unknown; cwd?: unknown }[]) {
      if (typeof p?.name === "string" && typeof p?.cwd === "string") {
        map.set(p.name, canonicalPath(p.cwd));
      }
    }
  } catch {
    // The links adapter reports this failure; here it just means no mapping.
  }
  return map;
}

/**
 * One read of the external world into one snapshot (the source catalog), with no user input at any point. External
 * sources are read-only; the only writes are to our own store. Only channel-selected projects are deep-scanned; it
 * creates no Inbox rows, Today items or other work.
 */
export async function refresh(paths: SourcePaths, repo: Repo, now = new Date()): Promise<Portfolio> {
  const { data: projects, issues } = await buildPortfolio({
    discovery: [ezbossLinksDiscovery(paths), ezcoderDiscovery(paths), pew2Discovery(paths)],
    agent: ezbossAgentState(paths, await linkNameMap(paths)),
    git: gitAdapter(),
    repo,
    home: paths.home,
    now,
  });

  const visible = projects.filter((p) => !p.override.hidden);
  return repo.transaction(() => {
    const portfolio: Portfolio = {
      generatedAt: now.toISOString(),
      coverage: {
        checked: visible.filter((p) => p.scanStatus === "checked").length,
        cached: visible.filter((p) => p.scanStatus === "cached").length,
        unavailable: visible.filter((p) => p.scanStatus === "unavailable").length,
        waitingOutsideCap: 0,
      },
      active: [],
      other: visible,
      hidden: projects.filter((p) => p.override.hidden),
      today: [],
      inbox: [],
      issues,
    };
    const current = presentPortfolio(portfolio, repo, now);
    repo.saveSnapshot(current);
    return current;
  });
}
