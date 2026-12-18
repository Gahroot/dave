/**
 * The live context block appended to DAVE's instructions. Bounded, speakable, never meeting transcripts, quotes,
 * private notes or commercial details: it covers the whole portfolio, so nothing channel-private belongs here.
 */
import type { ChannelServices } from "../channels/services.ts";
import { getChannel, listChannels } from "../channels/store.ts";
import { understanding } from "../channels/understanding.ts";
import type { PageContext } from "./types.ts";
import { speakable } from "./safety.ts";

export const CONTEXT_MAX_CHARS = 6000;

export type ContextDeps = { channels: ChannelServices; lastSummary: () => string | null };

/** The channel the user is looking at: the page context id or a #channel/<id> route. */
export function pageChannelId(channels: ChannelServices, page: PageContext): string | null {
  const fromRoute = page.route.match(/^#?channel\/(ch-[0-9a-f]{24})/)?.[1] ?? null;
  const id = page.projectId ?? fromRoute;
  return id && getChannel(channels.db, id) ? id : null;
}

export function voiceContext(deps: ContextDeps, page: PageContext, now: Date): string {
  const s = (t: string, max = 200) => speakable(t, max);
  const lines: string[] = ["## Live context (from DAVE's own records)", `Today is ${now.toISOString().slice(0, 10)}.`];
  const hereId = pageChannelId(deps.channels, page);
  const here = hereId ? getChannel(deps.channels.db, hereId) : null;
  lines.push(`The user is on the ${s(page.route.replace(/^#/, "").split(/[?/]/)[0] || "home", 40)} page${here ? `, looking at the ${s(here.name, 80)} channel` : ""}.`);
  try {
    const channels = listChannels(deps.channels.db);
    if (!channels.length) lines.push("The user has no channels yet. Offer to help create the first one from the home page.");
    else {
      lines.push("Channels, in the user's own order (never re-rank them):");
      const order = here ? [here, ...channels.filter((c) => c.id !== here.id)] : channels;
      for (const c of order.slice(0, 12)) {
        const u = understanding(deps.channels, c, { persist: false, includePrivate: false });
        const needs = u.needsMe[0] ? `needs you: ${s(u.needsMe[0].text, 140)}` : "nothing needs you";
        lines.push(`- ${s(c.name, 60)}${c.client && c.client !== c.name ? ` (${s(c.client, 60)})` : ""}${c.state === "paused" ? " [paused]" : ""}: ${s(u.objective?.text ?? "no objective yet", 160)}; ${needs}${u.provisional ? "; provisional" : ""}.`);
      }
    }
  } catch { lines.push("DAVE's channels are not available right now."); }
  const last = deps.lastSummary();
  if (last) lines.push(`Last voice session: ${s(last, 400)}`);
  let out = "";
  for (const l of lines) {
    if (out.length + l.length + 1 > CONTEXT_MAX_CHARS) break;
    out += `${l}\n`;
  }
  return out.trimEnd();
}
