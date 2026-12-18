import { afterEach, describe, expect, it } from "vitest";
import { acceptanceCounts } from "../src/channels/acceptance.ts";
import { listChanges, undoChange } from "../src/channels/changes.ts";
import { addSource, CH, fixture, NOW, OTHER, P1, P2, type Fixture } from "./channel-work-fixture.ts";

let f: Fixture | null = null;
afterEach(async () => { await f?.close(); f = null; });

async function northline(fx: Fixture) {
  const add = async (label: string, promise: string, extra: Record<string, unknown> = {}) => {
    const r = await fx.post(`/api/channels/${CH}/outcomes`, { phaseId: P1, label, promise, basis: "agreed", ...extra });
    expect(r.status).toBe(200);
    return (r.json.phases[0].outcomes as { id: string; label: string }[]).find((o) => o.label === label)!.id;
  };
  const o1 = await add("§2.1", "Authorized analysts can open the agreed reporting period.", { demonstration: "Allowed and denied access for the agreed roles" });
  const o2 = await add("§2.2", "The exported total agrees with the approved sample to the cent.", { dependencies: [{ text: "Approved sample", party: "client" }] });
  const o3 = await add("§2.3", "The client receives a guide covering the review and export workflow.");
  await fx.post(`/api/channels/${CH}/outcomes`, { phaseId: P1, label: "Dashboard", promise: "Dashboard redesign", basis: "proposed" });
  const ev = (body: Record<string, unknown>) => fx.post(`/api/channels/${CH}/evidence`, body);
  await ev({ outcomeId: o1, kind: "demo", summary: "Allowed and denied access shown for the agreed roles.", result: "pass", observedAt: "2026-12-10T10:00:00Z", version: "v2.0", environment: "staging" });
  await ev({ outcomeId: o2, kind: "test", summary: "Old version passed a different sample.", result: "pass", observedAt: "2026-11-01T10:00:00Z", version: "v1.4" });
  const fail = await ev({ outcomeId: o2, kind: "test", summary: "Expected $84,210.00. Current export $84,162.00.", result: "fail", observedAt: "2026-12-12T10:00:00Z", version: "v2.0" });
  await ev({ outcomeId: o3, kind: "receipt", summary: "Current guide covers review and export; dated receipt confirms delivery.", result: "pass", observedAt: "2026-12-11T10:00:00Z" });
  return { o1, o2, o3, fail };
}

describe("acceptance views", () => {
  it("reproduces the Northline worked example, then A10 and A11", async () => {
    f = await fixture();
    const { o1, o2, o3 } = await northline(f);
    let view = (await f.get(`/api/channels/${CH}/acceptance`)).json.phases[0];
    expect(view.phase.id).toBe(P1);
    expect(view.count).toMatchObject({ agreed: 3, verified: 2, failing: 1, unverified: 0, accepted: 0, deferred: 0, qualifier: null });
    expect(view.count.summary).toBe("Two of three agreed outcomes verified. §2.2 is failing. Client sign-off pending.");
    expect(view.outside.map((o: { label: string }) => o.label)).toEqual(["Dashboard"]);
    const byId = (id: string) => view.outcomes.find((o: { id: string }) => o.id === id);
    expect(byId(o1).verification).toBe("verified");
    expect(byId(o3).verification).toBe("verified");
    expect(byId(o2).verification).toBe("failing");
    expect(byId(o2).verificationWhy).toContain("$48.00 short (expected $84,210.00, observed $84,162.00)");
    expect(byId(o2).verificationWhy).toContain("does not settle this discrepancy");
    expect(view.exceptions.some((l: { text: string }) => l.text.startsWith("§2.2") && l.text.includes("$48.00 short"))).toBe(true);
    expect(view.exceptions.some((l: { text: string; party: string }) => l.text.includes("waits on the client") && l.party === "client")).toBe(true);
    expect(view.path.some((l: { text: string }) => l.text.includes("review §2.1, §2.3"))).toBe(true);

    // A10: a passing test from the wrong version never verifies §2.2.
    await f.post(`/api/channels/${CH}/evidence`, { outcomeId: o2, kind: "test", summary: "Totals match on the old sample.", result: "pass", observedAt: "2026-12-14T10:00:00Z", version: "v1.3", appliesToAgreed: false, mismatchWhy: "wrong version and sample" });
    view = (await f.get(`/api/channels/${CH}/acceptance`)).json.phases[0];
    expect(view.count).toMatchObject({ agreed: 3, verified: 2, failing: 1 });
    expect(byId(o2).verification).toBe("failing");
    const why = view.outcomes.find((o: { id: string }) => o.id === o2).verificationWhy as string;
    expect(why).toContain("$48.00 short");
    expect(why).toContain("does not count: it was observed on v1.3 (wrong version and sample)");

    // A11: current applicable evidence resolves it; the client approves two and defers the third.
    await f.post(`/api/channels/${CH}/evidence`, { outcomeId: o2, kind: "test", summary: "Export totals $84,210.00 on the approved sample.", result: "pass", observedAt: "2026-12-16T10:00:00Z", version: "v2.1", appliesToAgreed: true });
    await f.post(`/api/channels/${CH}/decisions`, { outcomeId: o1, kind: "accepted", by: "Dana", basis: "documented", at: "2026-12-17T10:00:00Z" });
    await f.post(`/api/channels/${CH}/decisions`, { outcomeId: o2, kind: "accepted", by: "Dana", basis: "documented", at: "2026-12-17T10:00:00Z" });
    await f.post(`/api/channels/${CH}/decisions`, { outcomeId: o3, kind: "deferred", by: "Dana", basis: "documented", at: "2026-12-17T10:00:00Z", conditions: "after training" });
    view = (await f.get(`/api/channels/${CH}/acceptance`)).json.phases[0];
    expect(view.count).toMatchObject({ agreed: 3, verified: 3, failing: 0, accepted: 2, deferred: 1 });
    expect(view.count.verified).not.toBe(view.count.accepted);
    expect(view.count.summary).toBe("Three of three agreed outcomes verified. Client accepted two, deferred one. The phase stays open.");
    expect(view.outcomes.find((o: { id: string }) => o.id === o3).decision.kind).toBe("deferred");
    expect(view.exceptions.some((l: { text: string }) => l.text.includes("§2.3 deferred by Dana") && l.text.includes("stays open"))).toBe(true);
    expect(f.db.prepare("SELECT status FROM channel_phases WHERE id = ?").get(P1)).toEqual({ status: "active" });
    expect(acceptanceCounts(f.db, CH)).toHaveLength(1);
    expect(acceptanceCounts(f.db, CH)[0]).toMatchObject({ phaseId: P1, phaseName: "Phase 1", accepted: 2, deferred: 1 });
  });

  it("never verifies from comparison or removed sources; missing schedules qualify every count", async () => {
    f = await fixture();
    addSource(f.db, "cs-000000000000000000000001", "project", "old-importer", "Old importer", "comparison");
    addSource(f.db, "cs-000000000000000000000002", "document", "missing:schedule-b", "Schedule B", "primary", "missing");
    const r = await f.post(`/api/channels/${CH}/outcomes`, { phaseId: P1, label: "§3", promise: "Imports all records", basis: "agreed" });
    const id = r.json.phases[0].outcomes[0].id;
    await f.post(`/api/channels/${CH}/evidence`, { outcomeId: id, kind: "test", summary: "Import ran", result: "pass", refs: [{ kind: "project", ref: "old-importer", label: "Old importer" }] });
    const view = (await f.get(`/api/channels/${CH}/acceptance`)).json.phases[0];
    expect(view.outcomes[0].verification).toBe("unverified");
    expect(view.outcomes[0].verificationWhy).toContain("comparison material");
    expect(view.count.qualifier).toBe("Schedule B is missing, so the count may be incomplete.");
    expect(view.count.summary).toBe("Zero of one agreed outcome verified. Client sign-off pending.");
  });

  it("missing evidence is unverified, not unfinished; phase-less outcomes get their own view", async () => {
    f = await fixture();
    await f.post(`/api/channels/${CH}/outcomes`, { promise: "Handover call held", basis: "owner_account" });
    const phases = (await f.get(`/api/channels/${CH}/acceptance`)).json.phases;
    expect(phases.map((p: { count: { phaseName: string } }) => p.count.phaseName)).toEqual(["Phase 1", "Phase 2", "No phase"]);
    const none = phases[2];
    expect(none.phase).toBeNull();
    expect(none.outcomes[0]).toMatchObject({ verification: "unverified", verificationWhy: "No evidence yet. Unverified does not mean unfinished." });
    expect(acceptanceCounts(f.db, CH).map((c) => c.phaseId)).toEqual([""]);
  });

  it("logs every write for exact undo and validates input", async () => {
    f = await fixture();
    const { o2, fail } = await northline(f);
    const failId = (f.db.prepare("SELECT id FROM channel_evidence WHERE summary LIKE 'Expected%'").get() as { id: string }).id;
    expect(fail.status).toBe(200);
    await f.post(`/api/channels/${CH}/evidence/${failId}/supersede`, {});
    let view = (await f.get(`/api/channels/${CH}/acceptance`)).json.phases[0];
    expect(view.outcomes.find((o: { id: string }) => o.id === o2).verification).toBe("verified"); // only the old pass remains
    const change = listChanges(f.db, CH).find((c) => c.summary.startsWith("Set aside evidence"))!;
    undoChange(f.db, CH, change.id, NOW.toISOString());
    view = (await f.get(`/api/channels/${CH}/acceptance`)).json.phases[0];
    expect(view.outcomes.find((o: { id: string }) => o.id === o2).verification).toBe("failing");

    const patched = await f.patch(`/api/channels/${CH}/outcomes/${o2}`, { promise: "Export total matches the approved sample to the cent.", phaseId: P2 });
    expect(patched.status).toBe(200);
    const moved = patched.json.phases[1].outcomes[0];
    expect(moved).toMatchObject({ id: o2, locked: true, phaseId: P2 });
    const corr = listChanges(f.db, CH).find((c) => c.summary.startsWith("Corrected outcome"))!;
    undoChange(f.db, CH, corr.id, NOW.toISOString());
    expect(f.db.prepare("SELECT phase_id, locked, promise FROM channel_outcomes WHERE id = ?").get(o2)).toEqual({ phase_id: P1, locked: 1, promise: "The exported total agrees with the approved sample to the cent." });

    const d = await f.post(`/api/channels/${CH}/decisions`, { outcomeId: o2, kind: "accepted", basis: "owner_account" });
    const dec = d.json.phases[0].outcomes.find((o: { id: string }) => o.id === o2).decision;
    expect(dec.basis).toBe("owner_account");
    expect((await f.post(`/api/channels/${CH}/decisions/${dec.id}/undo`, {})).json.phases[0].outcomes.find((o: { id: string }) => o.id === o2).decision).toBeNull();
    expect((await f.post(`/api/channels/${CH}/decisions/${dec.id}/undo`, {})).status).toBe(409);

    expect((await f.post(`/api/channels/${CH}/outcomes`, { promise: "x", basis: "promised" })).status).toBe(400);
    expect((await f.post(`/api/channels/${CH}/outcomes`, { phaseId: P1, label: "§2.1", promise: "dup", basis: "agreed" })).status).toBe(409);
    expect((await f.post(`/api/channels/${CH}/evidence`, { outcomeId: o2, kind: "test", summary: "x", result: "pass", observedAt: "yesterday" })).status).toBe(400);
    expect((await f.post(`/api/channels/${CH}/decisions`, { kind: "accepted", basis: "documented" })).status).toBe(400);
    expect((await f.get(`/api/channels/ch-ffffffffffffffffffffffff/acceptance`)).status).toBe(404);
    expect((await f.patch(`/api/channels/${OTHER}/outcomes/${o2}`, { promise: "steal" })).status).toBe(404);
  });
});
