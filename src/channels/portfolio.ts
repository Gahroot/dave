import { listChanges, logChange } from "./changes.ts";
import { newId } from "./ids.ts";
import type { ChannelServices } from "./services.ts";
import { coverageSummary } from "./sources.ts";
import {
  bad, conflict, getChannel, insertRow, listChannels, listEntries, listFacts, listPhases, listReminders, listSources, requireChannel, tx, updateRow, type Row, type Value,
} from "./store.ts";
import type { Channel, ChannelCard, ChannelDetail, ChannelKind, ChannelState, Line, Party, PortfolioHome, Reminder } from "./types.ts";
import { understanding } from "./understanding.ts";

/** The portfolio home: only channels the owner created, in the owner's order. Never ranked by activity. */
export function channelDetail(services: ChannelServices, channelId: string, all = false): ChannelDetail {
  const { db } = services;
  const channel = requireChannel(db, channelId);
  const sources = listSources(db, channelId);
  const facts = listFacts(db, channelId, all);
  return {
    channel, phases: listPhases(db, channelId), sources, coverage: coverageSummary(services, sources, listFacts(db, channelId)),
    understanding: understanding(services, channel, { persist: true }), facts, reminders: listReminders(db, channelId),
    changes: listChanges(db, channelId, 50), entries: listEntries(db, channelId, 30),
  };
}

function card(services: ChannelServices, channel: Channel): ChannelCard {
  const { db } = services;
  const u = understanding(services, channel, { persist: false });
  const phases = listPhases(db, channel.id);
  const phase = phases.find((p) => p.status === "active") ?? phases.find((p) => p.status !== "closed") ?? null;
  const acceptance = (phase ? u.phases.find((p) => p.phase.id === phase.id)?.acceptance : null) ?? u.phases.find((p) => p.acceptance)?.acceptance ?? null;
  const active = listSources(db, channel.id, false);
  const read = active.filter((s) => s.state === "readable").length;
  const unread = active.filter((s) => s.state !== "readable");
  const check: ChannelCard["check"] = !active.length ? "no_sources" : read === 0 ? "unchecked" : unread.length ? "partial" : "checked";
  const checkDetail = !active.length ? "No sources selected yet. DAVE works from what you tell it."
    : read === 0 ? "DAVE could not read any selected source yet." : unread.length ? `Could not fully read: ${unread.slice(0, 3).map((s) => s.label).join(", ")}.` : null;
  const changed = channel.lastViewedAt
    ? !!db.prepare("SELECT 1 FROM channel_changes WHERE channel_id = ? AND at > ? AND material = 1 LIMIT 1").get(channel.id, channel.lastViewedAt) : false;
  const awaiting = [...new Set<Party>([...(u.needsMe.length ? ["me" as const] : []), ...u.waitingOn.map((l) => l.party ?? "unknown")])];
  const today = services.now().toISOString().slice(0, 10);
  const dated = [
    ...listFacts(db, channel.id).filter((f) => f.dueAt).map((f) => ({ at: f.dueAt ?? "", text: f.text })),
    ...listReminders(db, channel.id).filter((r) => r.state === "active" && r.dueAt).map((r) => ({ at: r.dueAt ?? "", text: r.text })),
  ].filter((d) => d.at.slice(0, 10) >= today).sort((a, b) => a.at.localeCompare(b.at));
  const standing = acceptance?.summary ?? (u.waitingOn[0] ? `${u.waitingOn[0].why ?? "Waiting"}: ${u.waitingOn[0].text}` : u.provisional ? u.provisionalWhy : null);
  return {
    channel, objective: u.objective?.text ?? null, phaseName: phase?.name ?? null, stage: phase?.stage ?? null, standing, needsMe: u.needsMe[0]?.text ?? null,
    acceptance, quiet: u.quiet, check, checkDetail, changedSinceViewed: changed, awaiting, nextDate: dated[0] ?? null,
  };
}

/** `archived` lists only archived channels (for reference and restore); otherwise the portfolio without them. */
export function home(services: ChannelServices, options: { archived?: boolean } = {}): PortfolioHome {
  const channels = options.archived ? listChannels(services.db, true).filter((c) => c.state === "archived") : listChannels(services.db);
  const total = (services.db.prepare("SELECT COUNT(*) AS n FROM channels").get() as { n: number }).n;
  const archived = (services.db.prepare("SELECT COUNT(*) AS n FROM channels WHERE state = 'archived'").get() as { n: number }).n;
  const groups = options.archived ? [] : [...new Set(channels.map((c) => c.group).filter((g): g is string => !!g))];
  return { generatedAt: services.now().toISOString(), cards: channels.map((c) => card(services, c)), groups, archivedCount: archived, firstRun: total === 0 };
}

export type ChannelInput = { name?: string; client?: string | null; kind?: ChannelKind; purpose?: string | null; group?: string | null; pinned?: boolean; state?: ChannelState };

export function createChannel(services: ChannelServices, input: ChannelInput & { name: string }): string {
  const { db } = services;
  const at = services.now().toISOString();
  const id = newId("channel");
  tx(db, () => {
    const max = db.prepare("SELECT MAX(position) AS m FROM channels").get() as { m: number | null };
    insertRow(db, "channels", {
      id, name: input.name, client: input.client ?? null, kind: input.kind ?? "client", purpose: input.purpose ?? null, group_name: input.group ?? null,
      position: (max.m ?? -1) + 1, pinned: 0, state: "active", paused_at: null, archived_at: null, created_at: at, updated_at: at, last_viewed_at: at,
    });
    logChange(db, { channelId: id, kind: "channel", summary: `Created ${input.name}`, at, material: false });
  });
  return id;
}

export function patchChannel(services: ChannelServices, channelId: string, p: ChannelInput): void {
  const { db } = services;
  const ch = requireChannel(db, channelId);
  const at = services.now().toISOString();
  const patch: Record<string, Value> = {};
  if (p.name !== undefined) patch.name = p.name;
  if (p.client !== undefined) patch.client = p.client;
  if (p.kind !== undefined) patch.kind = p.kind;
  if (p.purpose !== undefined) patch.purpose = p.purpose;
  if (p.group !== undefined) patch.group_name = p.group;
  if (p.pinned !== undefined) patch.pinned = p.pinned ? 1 : 0;
  if (p.state !== undefined && p.state !== ch.state) {
    patch.state = p.state;
    patch.paused_at = p.state === "paused" ? at : null;
    patch.archived_at = p.state === "archived" ? at : null;
  }
  tx(db, () => {
    const op = updateRow(db, "channels", channelId, patch);
    if (!op) return;
    db.prepare("UPDATE channels SET updated_at = ? WHERE id = ?").run(at, channelId);
    const what = p.state && p.state !== ch.state ? { active: "Restored", paused: "Paused", archived: "Archived" }[p.state] + ` ${ch.name}` : `Updated ${Object.keys(op.before ?? {}).map((c) => c.replace("_name", "").replace("_", " ")).join(", ")}`;
    logChange(db, { channelId, kind: "channel", summary: what, at, material: !!(p.state && p.state !== ch.state) || p.purpose !== undefined, ops: [op] });
  });
}

/** The owner's order. Pinned channels still sort first; ids not listed keep their relative order after the listed ones. */
export function reorder(services: ChannelServices, ids: string[]): void {
  const { db } = services;
  if (new Set(ids).size !== ids.length) throw bad("Duplicate channel");
  const channels = listChannels(db, true);
  const known = new Set(channels.map((c) => c.id));
  if (ids.some((id) => !known.has(id))) throw conflict("Unknown channel in the order");
  const rest = channels.filter((c) => !ids.includes(c.id)).sort((a, b) => a.position - b.position);
  const order = [...ids, ...rest.map((c) => c.id)];
  const at = services.now().toISOString();
  tx(db, () => order.forEach((id, position) => {
    const op = updateRow(db, "channels", id, { position });
    if (op) logChange(db, { channelId: id, kind: "channel", summary: "Moved in your portfolio", at, material: false, ops: [op] });
  }));
}

/** Before pausing: dated obligations and active reminders that could be affected. */
export function pausePreview(services: ChannelServices, channelId: string): { obligations: Line[]; reminders: Reminder[] } {
  requireChannel(services.db, channelId);
  const obligations = listFacts(services.db, channelId).filter((f) => f.dueAt).sort((a, b) => (a.dueAt ?? "").localeCompare(b.dueAt ?? ""))
    .map((f) => ({ text: f.text, refs: [f.id], party: f.party, why: `Due ${(f.dueAt ?? "").slice(0, 10)}`, consequence: null }));
  return { obligations, reminders: listReminders(services.db, channelId).filter((r) => r.state === "active") };
}

/** "What changed since I last looked" is measured from here. Bookkeeping only; not a change. */
export function markViewed(services: ChannelServices, channelId: string): void {
  if (!getChannel(services.db, channelId)) throw bad("Unknown channel");
  services.db.prepare("UPDATE channels SET last_viewed_at = ? WHERE id = ?").run(services.now().toISOString(), channelId);
}

export const channelNames = (services: ChannelServices): Row[] => services.db.prepare("SELECT id, name, client, state FROM channels").all() as Row[];
