import type { ChannelServices } from "./services.ts";
import type { AcceptanceView, Evidence, Outcome, ReviewPackage } from "./types.ts";
import { acceptanceSnapshot, acceptanceViews, evidenceProblem, moneyGap } from "./acceptance.ts";
import { commercialView } from "./commercials.ts";
import { body, checkPhase, oneOf, outcomeName, requireChannel, type Row } from "./work-rows.ts";

/**
 * The acceptance review package (PRD §6 "From acceptance to a useful review package"). A DRAFT: it performs no writes,
 * never sends, signs, accepts or closes anything. The client variant excludes private facts, commercials, other
 * channels' data, inferred material, owner-only accounts and any unverified claim, and lists what it withheld.
 */
export function reviewPackage(services: ChannelServices, channelId: string, input: unknown): ReviewPackage {
  const { db } = services;
  const channel = requireChannel(db, channelId);
  const b = body(input);
  const variant = oneOf(b.variant, ["private", "client"] as const, "variant", true);
  const phaseId = checkPhase(db, channelId, b.phaseId) ?? null;
  const client = variant === "client";
  const views = acceptanceViews(db, channelId).filter((v) => (phaseId ? v.phase?.id === phaseId : v.outcomes.length || v.outside.length));
  const snap = acceptanceSnapshot(db, channelId);
  const withheld = new Set<string>();
  const facts = db.prepare("SELECT kind, text, basis, private, party FROM channel_facts WHERE channel_id = ? AND status = 'current' ORDER BY created_at, rowid").all(channelId) as Row[];
  // Names of other engagements: their data must never appear in this channel's client draft.
  const others = (db.prepare("SELECT name, client FROM channels WHERE id != ?").all(channelId) as Row[])
    .flatMap((r) => [String(r.name), r.client ? String(r.client) : ""]).filter((n) => n.length >= 3 && n.toLowerCase() !== channel.name.toLowerCase() && n.toLowerCase() !== (channel.client ?? "").toLowerCase());
  const mentionsOther = (t: string) => others.some((n) => t.toLowerCase().includes(n.toLowerCase()));
  const selected = new Set((db.prepare("SELECT kind, ref FROM channel_sources WHERE channel_id = ? AND removed_at IS NULL").all(channelId) as Row[]).map((r) => `${String(r.kind)}:${String(r.ref)}`));

  /** Evidence a client may see: applicable, independent, from this engagement's selected material. */
  function shareable(e: Evidence, name: string): boolean {
    if (!client) return true;
    if (evidenceProblem(e, snap.sources)) { withheld.add(`Evidence for ${name} that does not apply to the agreed version, sample or source`); return false; }
    if (e.kind === "owner_report") { withheld.add(`Your own report on ${name} (not independent evidence)`); return false; }
    if (mentionsOther(e.summary)) { withheld.add(`Evidence for ${name} that mentions another engagement`); return false; }
    const foreign = e.refs.some((r) => (r.kind === "meeting" || r.kind === "document" || r.kind === "project") && r.ref && !selected.has(`${r.kind}:${r.ref}`));
    if (foreign) { withheld.add(`Evidence for ${name} from material not selected for this engagement`); return false; }
    return true;
  }
  const evidenceFor = (o: Outcome) => snap.evidence.filter((e) => e.outcomeId === o.id).sort((a, b2) => b2.observedAt.localeCompare(a.observedAt));
  const decisionLine = (o: Outcome): string | null => {
    const d = o.decision; if (!d) return null;
    if (client && d.basis === "owner_account") { withheld.add(`A decision on ${outcomeName(o)} known only from your account`); return null; }
    return `Client decision: ${d.kind.replace(/_/g, " ")}${d.by ? ` by ${d.by}` : ""} on ${d.at.slice(0, 10)}${d.conditions ? ` (${d.conditions})` : ""}.`;
  };
  /** Verified AND backed by evidence the client may see (client variant); every verified outcome in the private one. */
  const shown = (o: Outcome) => o.verification === "verified" && (!client || evidenceFor(o).some((e) => e.result === "pass" && shareable(e, outcomeName(o))));
  function failure(o: Outcome): string {
    const fail = evidenceFor(o).find((e) => e.result === "fail" && shareable(e, outcomeName(o)));
    const gap = fail ? moneyGap(fail.summary) : null;
    return `Open exception${fail ? ` (${fail.observedAt.slice(0, 10)})` : ""}: ${gap ? `${gap}.` : fail ? `${fail.summary.replace(/\.?$/, ".")}` : "a current check does not pass."} This is being resolved before acceptance.`;
  }
  function status(o: Outcome): string {
    const name = outcomeName(o);
    const ev = evidenceFor(o).filter((e) => e.result !== "info");
    const usable = ev.filter((e) => shareable(e, name));
    if (!client) return `${o.verification}. ${o.verificationWhy}`;
    if (o.verification === "verified") {
      const pass = usable.find((e) => e.result === "pass");
      if (pass) return `Demonstrated on ${pass.observedAt.slice(0, 10)}${pass.version ? ` (${pass.version})` : ""}: ${pass.summary}`;
      withheld.add(`A verification claim for ${name} whose evidence is not suitable to share`);
      return "Not yet demonstrated in material we can share.";
    }
    if (o.verification === "failing") return "Open exception: see Exceptions.";
    if (ev.length) withheld.add(`Unverified progress on ${name} (not stated as done)`);
    return o.verification === "partial" ? "Partly demonstrated; not yet complete." : "Not yet demonstrated.";
  }

  const md: string[] = [];
  const phaseName = views.length === 1 ? views[0]!.count.phaseName : "All phases";
  const title = `${channel.name} · ${phaseName} · Acceptance review${client ? " (client draft)" : " (private)"}`;
  md.push(`# ${title}`, "", `_Draft prepared by DAVE on ${services.now().toISOString().slice(0, 10)}. Nothing has been sent, signed, accepted or closed._`, "");
  if (!views.some((v) => v.outcomes.length)) md.push("No agreed outcomes are recorded for this phase yet, so there is nothing to put up for acceptance.", "");
  for (const v of views) md.push(...section(v));
  if (!client) {
    const privateFacts = facts.filter((f) => f.private === 1 || f.kind === "risk" || f.basis === "inference");
    if (privateFacts.length) md.push("## Private notes and negotiation concerns", "", ...privateFacts.map((f) => `- ${String(f.text)}${f.basis === "inference" ? " (DAVE's inference)" : ""}`), "");
    const commercial = commercialView(db, channelId, services.now());
    if (commercial.terms.length) md.push("## Commercial context (private)", "", commercial.summary, "", ...commercial.lines.map((l) => `- ${l.explanation}`), "");
  } else {
    const priv = facts.filter((f) => f.private === 1).length;
    if (priv) withheld.add(`${priv} private note${priv === 1 ? "" : "s"} and negotiation concern${priv === 1 ? "" : "s"}`);
    const inferred = facts.filter((f) => f.private !== 1 && f.basis === "inference").length;
    if (inferred) withheld.add(`${inferred} point${inferred === 1 ? "" : "s"} DAVE inferred (internal speculation)`);
    if ((db.prepare("SELECT COUNT(*) AS n FROM channel_terms WHERE channel_id = ?").get(channelId) as { n: number }).n
      || (db.prepare("SELECT COUNT(*) AS n FROM channel_commercial_events WHERE channel_id = ?").get(channelId) as { n: number }).n) withheld.add("Commercial terms, fees and billing status");
  }

  function section(v: AcceptanceView): string[] {
    const out: string[] = [];
    if (views.length > 1) out.push(`## ${v.count.phaseName}`, "");
    out.push(`**Where things stand.** ${v.count.summary}${v.count.qualifier ? ` ${v.count.qualifier}` : ""}`, "");
    if (v.outcomes.length) {
      out.push("### Agreed outcomes", "");
      for (const o of v.outcomes) {
        const d = decisionLine(o);
        out.push(`- **${o.label ?? "Outcome"}**: ${o.promise}`, `  - ${status(o)}`, ...(d ? [`  - ${d}`] : []));
      }
      out.push("");
    }
    const exceptions: string[] = [];
    for (const o of v.outcomes) {
      if (o.verification === "failing") exceptions.push(`${outcomeName(o)}: ${client ? failure(o) : o.verificationWhy}`);
      if (o.decision && o.decision.kind !== "accepted" && !(client && o.decision.basis === "owner_account")) exceptions.push(`${outcomeName(o)}: ${o.decision.kind.replace(/_/g, " ")}${o.decision.conditions ? ` (${o.decision.conditions})` : ""}${o.decision.kind === "deferred" ? "; it stays open in this phase" : ""}.`);
    }
    if (!client) for (const x of v.exceptions) if (!exceptions.some((e) => x.text.startsWith(e.split(":")[0]!)) ) exceptions.push(x.text);
    if (v.count.qualifier) exceptions.push(client ? `${v.count.qualifier.replace(" so the count may be incomplete", " so this list may be incomplete")} Please share it.` : v.count.qualifier);
    if (exceptions.length) out.push("### Exceptions", "", ...[...new Set(exceptions)].map((e) => `- ${e}`), "");
    const deps = v.outcomes.flatMap((o) => o.dependencies.map((d) => `${outcomeName(o)}: ${d.text} (${d.party === "me" ? "us" : d.party === "client" ? "client" : d.party === "third_party" ? "third party" : "owner not yet known"})`));
    const depFacts = facts.filter((f) => f.kind === "dependency" && (!client || (f.private !== 1 && f.basis !== "inference"))).map((f) => String(f.text));
    if (deps.length || depFacts.length) out.push("### Dependencies", "", ...[...deps, ...depFacts].map((d) => `- ${d}`), "");
    const asks: string[] = [];
    const ready = v.outcomes.filter((o) => shown(o) && !o.decision);
    if (ready.length) asks.push(`Review and accept ${ready.map(outcomeName).join(", ")}${ready.some((o) => o.reviewWindow) ? ` within the agreed review window (${ready.map((o) => o.reviewWindow).filter(Boolean).join("; ")})` : ""}.`);
    for (const o of v.outcomes.filter((x) => x.verification === "failing")) asks.push(`Confirm which sample and environment govern ${outcomeName(o)} before it is shown again.`);
    for (const o of v.outcomes.filter((x) => x.decision?.kind === "deferred")) asks.push(`Agree when ${outcomeName(o)} comes back for a decision.`);
    if (asks.length) out.push("### Decisions requested", "", ...asks.map((a) => `- ${a}`), "");
    const demo = v.outcomes.filter((o) => shown(o) && o.demonstration);
    if (demo.length) out.push("### Demonstration sequence", "", ...demo.map((o, i) => `${i + 1}. ${outcomeName(o)}: ${o.demonstration}${o.demonstrationSuggested ? " (proposed)" : ""}`), "");
    const cannot = v.outcomes.filter((o) => !shown(o));
    if (cannot.length) out.push("### Cannot be demonstrated yet", "", ...cannot.map((o) => `- ${outcomeName(o)}${o.verification === "failing" ? ": open exception above" : ": no evidence we can show yet"}`), "");
    const outside = v.outside.filter((o) => !client || ["proposed", "excluded", "replaced"].includes(o.basis));
    if (client && outside.length < v.outside.length) withheld.add(`${v.outside.length - outside.length} outcome${v.outside.length - outside.length === 1 ? "" : "s"} DAVE inferred or that are disputed internally`);
    if (outside.length) out.push("### Outside this review", "", ...outside.map((o) => `- ${outcomeName(o)}: ${o.basis === "proposed" ? "proposed, not part of the agreed scope" : o.basis}${client ? "" : ` — ${o.promise}`}`), "");
    return out;
  }

  let markdown = md.join("\n").replace(/\n{3,}/g, "\n\n").trim() + "\n";
  if (client) {
    // Safety net: drop any line that would leak a private note or another engagement.
    const privateTexts = facts.filter((f) => f.private === 1).map((f) => String(f.text).toLowerCase()).filter((t) => t.length >= 12);
    const lines = markdown.split("\n");
    const kept = lines.filter((l) => !(mentionsOther(l) || privateTexts.some((t) => l.toLowerCase().includes(t))));
    if (kept.length < lines.length) withheld.add("Lines that referred to private notes or another engagement");
    markdown = kept.join("\n");
  }
  return { channelId, phaseId, variant, title, markdown, withheld: [...withheld], generatedAt: services.now().toISOString() };
}
