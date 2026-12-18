import { afterEach, describe, expect, it } from "vitest";
import { addSource, CH, changeCount, fixture, OTHER, P1, type Fixture } from "./channel-work-fixture.ts";

let f: Fixture | null = null;
afterEach(async () => { await f?.close(); f = null; });

const proposalOutcomes = [
  { label: "§1", promise: "Analysts open the agreed period", basis: "agreed", documentId: "signed", locator: "§1", demonstrationSuggested: false, demonstration: "Open March as an analyst" },
  { label: "§2", promise: "Export reconciles to the approved sample", basis: "agreed", documentId: "signed", locator: "§2", dependencies: [{ text: "Approved sample", party: "client" }] },
  { label: "§3", promise: "Accurate reports", basis: "agreed", documentId: "signed", locator: "§3", ambiguity: "Which data, date range, currency and tolerance apply?", demonstration: "Reconcile totals to the cent against an agreed sample" },
  { label: "P4", promise: "Dashboard redesign", basis: "proposed", documentId: "proposal-final", locator: "p. 4" },
  { label: "P5", promise: "Second reporting product", basis: "proposed", documentId: "proposal-final", locator: "p. 5" },
];

describe("acceptance extraction (A06, A07)", () => {
  it("keeps proposal-only outcomes outside the count, flags ambiguity without inventing a tolerance, and qualifies for a missing schedule", async () => {
    f = await fixture();
    f.docs.set("signed", "Signed scope. §1 ... §2 ... §3 Accurate reports. See Schedule B (§4).");
    f.docs.set("proposal-final", "PROPOSAL FINAL v9 ... dashboard ... second product");
    addSource(f.db, "cs-000000000000000000000011", "document", "signed", "Signed scope");
    addSource(f.db, "cs-000000000000000000000012", "document", "proposal-final", "Proposal (FINAL)");
    f.replies.set("channel-acceptance-extract", () => ({ outcomes: proposalOutcomes.map((o) => ({ ...o, phase: "Phase 1" })), missing: [{ label: "Schedule B", documentId: "signed", locator: "§4" }], provided: [], notes: [] }));
    const r = await f.post(`/api/channels/${CH}/acceptance/extract`, {});
    expect(r.status).toBe(200);
    expect(r.json.interpreted).toBe(true);
    expect(f.calls[0]!.system).toContain("FINAL");
    expect(f.calls[0]!.user).toContain("role=primary");
    const p1 = r.json.phases[0];
    expect(p1.count).toMatchObject({ agreed: 3, verified: 0, unverified: 3, qualifier: "Schedule B is missing, so the count may be incomplete." });
    expect(p1.outside.map((o: { label: string }) => o.label)).toEqual(["P4", "P5"]);
    const s3 = p1.outcomes.find((o: { label: string }) => o.label === "§3");
    expect(s3.promise).toBe("Accurate reports");
    expect(s3.demonstrationSuggested).toBe(true);
    expect(s3.demonstration).toContain("Suggested check (for discussion, not a client requirement)");
    expect(s3.demonstration).toContain("tolerance still to be agreed");
    expect(s3.demonstration).not.toContain("to the cent");
    expect(r.json.notes.some((n: string) => n.includes("ambiguous"))).toBe(true);
    const s2 = p1.outcomes.find((o: { label: string }) => o.label === "§2");
    expect(s2.dependencies).toEqual([{ text: "Approved sample", party: "client" }]);
    expect(s2.refs[0]).toMatchObject({ kind: "document", ref: "signed", locator: "§2", label: "Signed scope" });
    expect(f.db.prepare("SELECT ref, state, label FROM channel_sources WHERE ref LIKE 'missing:%'").all()).toEqual([{ ref: "missing:schedule-b", state: "missing", label: "Schedule B" }]);

    // Re-running unchanged material changes nothing.
    const before = changeCount(f.db);
    const again = await f.post(`/api/channels/${CH}/acceptance/extract`, {});
    expect(changeCount(f.db)).toBe(before);
    expect(again.json.phases[0].outcomes).toHaveLength(3);
    expect(again.json.notes).toContain("Nothing changed: the documents match what DAVE already has.");

    // The owner corrects §1 (locks it); a later exhibit updates only the affected outcome and resolves the schedule.
    const s1 = p1.outcomes.find((o: { label: string }) => o.label === "§1");
    await f.patch(`/api/channels/${CH}/outcomes/${s1.id}`, { promise: "Authorized analysts open the agreed reporting period" });
    f.docs.set("schedule-b", "Schedule B. P4 dashboard redesign is included in Phase 1.");
    addSource(f.db, "cs-000000000000000000000013", "document", "schedule-b", "Schedule B");
    f.replies.set("channel-acceptance-extract", () => ({
      outcomes: [
        ...proposalOutcomes.slice(0, 3).map((o) => ({ ...o, phase: "Phase 1", promise: o.label === "§1" ? "Changed by model" : o.promise })),
        { ...proposalOutcomes[3], phase: "Phase 1", basis: "agreed", documentId: "schedule-b", locator: "Schedule B" },
        { ...proposalOutcomes[4], phase: "Phase 1" },
      ],
      missing: [], provided: [{ label: "Schedule B", documentId: "schedule-b" }], notes: [],
    }));
    const later = await f.post(`/api/channels/${CH}/acceptance/extract`, {});
    const v = later.json.phases[0];
    expect(v.count).toMatchObject({ agreed: 4, qualifier: null });
    expect(v.outcomes.find((o: { id: string }) => o.id === s1.id).promise).toBe("Authorized analysts open the agreed reporting period");
    expect(later.json.notes).toContain("1 outcome you corrected was left as you set it.");
    const logged = f.db.prepare("SELECT undo_json FROM channel_changes WHERE summary LIKE 'Read %' ORDER BY rowid DESC LIMIT 1").get() as { undo_json: string };
    expect(JSON.parse(logged.undo_json).ops).toHaveLength(2); // only P4 and the schedule source changed
  });

  it("works without the model and refuses unselected documents", async () => {
    f = await fixture();
    f.docs.set("signed", "Signed scope");
    addSource(f.db, "cs-000000000000000000000011", "document", "signed", "Signed scope");
    f.setConnected(false);
    const r = await f.post(`/api/channels/${CH}/acceptance/extract`, {});
    expect(r.status).toBe(200);
    expect(r.json.interpreted).toBe(false);
    expect(r.json.notes[0]).toContain("ChatGPT isn't connected");
    expect(changeCount(f.db)).toBe(0);
    expect((await f.post(`/api/channels/${CH}/acceptance/extract`, { documentIds: ["elsewhere"] })).status).toBe(400);
  });
});

describe("review package (A13)", () => {
  it("client draft omits private facts, commercials, other clients and wrong-version claims; nothing is written", async () => {
    f = await fixture();
    addSource(f.db, "cs-000000000000000000000021", "meeting", "rec-shared", "Shared review call");
    const at = "2026-12-18T10:00:00.000Z";
    const fact = (id: string, kind: string, t: string, priv: number, basis = "owner") =>
      f!.db.prepare("INSERT INTO channel_facts (id, channel_id, kind, subject_key, text, basis, private, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)").run(id, CH, kind, id, t, basis, priv, at, at);
    fact("cf-000000000000000000000001", "risk", "We could push for a change order on the export work", 1);
    fact("cf-000000000000000000000002", "dependency", "Jen sends the replacement sample on Wednesday", 0, "meeting");
    fact("cf-000000000000000000000003", "assumption", "Probably the boundary-date records cause the gap", 0, "inference");
    const out = await f.post(`/api/channels/${CH}/outcomes`, { phaseId: P1, label: "§2.1", promise: "Analysts open the agreed period", basis: "agreed", demonstration: "Open March as an analyst, then as a viewer" });
    const o1 = out.json.phases[0].outcomes[0].id;
    const o2 = (await f.post(`/api/channels/${CH}/outcomes`, { phaseId: P1, label: "§2.2", promise: "Export total agrees to the cent", basis: "agreed" })).json.phases[0].outcomes[1].id;
    const o3 = (await f.post(`/api/channels/${CH}/outcomes`, { phaseId: P1, label: "§2.3", promise: "Guide delivered", basis: "agreed" })).json.phases[0].outcomes[2].id;
    await f.post(`/api/channels/${CH}/evidence`, { outcomeId: o1, kind: "demo", summary: "Access demo for agreed roles", result: "pass", observedAt: "2026-12-10T10:00:00Z", refs: [{ kind: "meeting", ref: "rec-shared", label: "Shared review call" }] });
    await f.post(`/api/channels/${CH}/evidence`, { outcomeId: o2, kind: "test", summary: "Expected $84,210.00, export $84,162.00", result: "fail", observedAt: "2026-12-12T10:00:00Z" });
    await f.post(`/api/channels/${CH}/evidence`, { outcomeId: o2, kind: "test", summary: "Fieldstone export matched on their data", result: "pass", observedAt: "2026-12-13T10:00:00Z", appliesToAgreed: false });
    await f.post(`/api/channels/${CH}/evidence`, { outcomeId: o3, kind: "owner_report", summary: "I emailed the guide", result: "pass", observedAt: "2026-12-11T10:00:00Z" });
    await f.post(`/api/channels/${CH}/commercials/terms`, { kind: "fee", text: "Phase 1 fee of 42,000 USD", amountCents: 4_200_000, currency: "USD", basis: "documented" });
    f.db.prepare("INSERT INTO channel_facts (id, channel_id, kind, subject_key, text, basis, private, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)").run("cf-000000000000000000000009", OTHER, "note", "x", "Fieldstone margin is thin", "owner", 1, at, at);
    const before = changeCount(f.db);

    const client = (await f.post(`/api/channels/${CH}/review-package`, { phaseId: P1, variant: "client" })).json;
    expect(changeCount(f.db)).toBe(before);
    expect(client.variant).toBe("client");
    expect(client.title).toBe("Northline · Phase 1 · Acceptance review (client draft)");
    const md = client.markdown as string;
    expect(md).toContain("Nothing has been sent, signed, accepted or closed.");
    expect(md).toContain("Demonstrated on 2026-12-10: Access demo for agreed roles");
    expect(md).toContain("$48.00 short");
    expect(md).toContain("Jen sends the replacement sample on Wednesday");
    expect(md).toContain("- Review and accept §2.1.");
    expect(md).toContain("- §2.3: no evidence we can show yet");
    expect(md).toContain("### Demonstration sequence");
    expect(md).toContain("### Cannot be demonstrated yet");
    for (const banned of ["change order", "Fieldstone", "42,000", "boundary-date", "I emailed the guide", "margin"]) expect(md).not.toContain(banned);
    expect(client.withheld).toEqual(expect.arrayContaining([
      "1 private note and negotiation concern", "Commercial terms, fees and billing status", "1 point DAVE inferred (internal speculation)",
      "Your own report on §2.3 (not independent evidence)",
    ]));
    expect(client.withheld.some((w: string) => w.includes("does not apply to the agreed version"))).toBe(true);

    const priv = (await f.post(`/api/channels/${CH}/review-package`, { phaseId: P1, variant: "private" })).json;
    expect(priv.withheld).toEqual([]);
    expect(priv.markdown).toContain("change order");
    expect(priv.markdown).toContain("Commercial context (private)");
    expect(priv.markdown).not.toContain("Fieldstone margin");
    expect(changeCount(f.db)).toBe(before);
    expect((await f.post(`/api/channels/${CH}/review-package`, { variant: "public" })).status).toBe(400);
  });
});
