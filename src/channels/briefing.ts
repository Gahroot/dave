import type { ChannelServices } from "./services.ts";
import { bad, listChannels, listFacts, listReminders } from "./store.ts";
import type { BriefingRequest, BriefingResponse, Channel, Understanding } from "./types.ts";
import { understanding } from "./understanding.ts";

/**
 * A cross-channel briefing on request: only the named channels or group, in the owner's portfolio order, each with
 * why it qualifies. Read-only; never reorders and never creates a list to maintain. Private facts are left out.
 */
const DAY_MS = 86_400_000;
type Check = { name: string; test: (c: Channel, u: Understanding, nextAt: number | null) => boolean; why: string };

function criteria(services: ChannelServices, q: string): { kind: Check | null; topics: Check[]; time: Check | null } {
  const now = services.now().getTime();
  const has = (re: RegExp) => re.test(q);
  const terms = (c: Channel) => (services.db.prepare("SELECT COUNT(*) AS n FROM channel_terms WHERE channel_id = ?").get(c.id) as { n: number }).n > 0;
  const topics: Check[] = [];
  if (has(/accept|sign.?off|review/)) topics.push({ name: "acceptance", test: (_c, u) => u.phases.some((p) => (p.acceptance?.agreed ?? 0) > 0 || p.phase.stage === "acceptance"), why: "has an acceptance position" });
  if (has(/pay|invoice|billing|commercial|fee/)) topics.push({ name: "payment", test: (c) => terms(c), why: "has recorded commercial terms" });
  if (has(/wait|blocked|client input|on them/)) topics.push({ name: "waiting", test: (_c, u) => u.waitingOn.length > 0, why: "is waiting on someone else" });
  if (has(/need(s)? me|on me|my move|decision|decide/)) topics.push({ name: "needs me", test: (_c, u) => u.needsMe.length > 0, why: "needs a decision from you" });
  if (has(/risk/)) topics.push({ name: "risk", test: (_c, u) => u.risks.length > 0, why: "has an open risk" });
  const days = has(/today/) ? 1 : has(/this week|next 7|week/) ? 7 : has(/this month|month/) ? 31 : null;
  const time: Check | null = days ? { name: "date", test: (_c, _u, at) => at !== null && at <= now + days * DAY_MS, why: `has something dated within ${days === 1 ? "today" : days === 7 ? "the week" : "the month"}` } : null;
  const kind: Check | null = has(/internal|own product/) ? { name: "internal", test: (c) => c.kind === "internal", why: "is internal" }
    : has(/client/) ? { name: "client", test: (c) => c.kind === "client", why: "is client work" } : null;
  return { kind, topics, time };
}

function nextAt(services: ChannelServices, c: Channel): number | null {
  const today = services.now().toISOString().slice(0, 10);
  const dates = [...listFacts(services.db, c.id).map((f) => f.dueAt), ...listReminders(services.db, c.id).filter((r) => r.state === "active").map((r) => r.dueAt)]
    .filter((d): d is string => !!d && d.slice(0, 10) >= today).map((d) => Date.parse(d)).filter((n) => !Number.isNaN(n)).sort((a, b) => a - b);
  return dates[0] ?? null;
}

export async function briefing(services: ChannelServices, req: BriefingRequest): Promise<BriefingResponse> {
  const all = listChannels(services.db);
  let chosen = all;
  if (req.channelIds) {
    const known = new Set(all.map((c) => c.id));
    if (req.channelIds.some((id) => !known.has(id))) throw bad("Unknown channel");
    chosen = all.filter((c) => req.channelIds?.includes(c.id));
  } else if (req.group !== undefined) chosen = all.filter((c) => c.group === req.group);
  const question = req.question?.trim() || null;
  const crit = question ? criteria(services, question.toLowerCase()) : { kind: null, topics: [], time: null };
  const scope = req.channelIds ? "You named it." : req.group !== undefined ? `It is in ${req.group}.` : "It is in your portfolio.";
  const entries = chosen.map((c) => {
    const u = understanding(services, c, { persist: false, includePrivate: false });
    const at = nextAt(services, c);
    const fails: string[] = [], passes: string[] = [];
    for (const k of [crit.kind, crit.time].filter((x): x is Check => !!x)) (k.test(c, u, at) ? passes : fails).push(k.why);
    if (crit.topics.length) {
      const hit = crit.topics.filter((t) => t.test(c, u, at));
      if (hit.length) passes.push(...hit.map((t) => t.why)); else fails.push(`no ${crit.topics.map((t) => t.name).join(" or ")} in view`);
    }
    const qualifies = !fails.length;
    const why = !question ? scope : qualifies ? (passes.length ? `It ${passes.join(" and ")}.` : scope) : `Left out: ${fails.join("; ")}.`;
    return { channelId: c.id, name: c.name, qualifies, why, summary: u.headline };
  });
  const shown = entries.filter((e) => e.qualifies);
  const text = shown.length ? shown.map((e) => `${e.name}: ${e.summary}`).join("\n\n") : question ? "None of the selected channels qualifies." : "No channels selected.";
  return { generatedAt: services.now().toISOString(), question, entries, text, interpreted: false };
}
