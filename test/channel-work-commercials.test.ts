import { afterEach, describe, expect, it } from "vitest";
import { listChanges, undoChange } from "../src/channels/changes.ts";
import { addSource, CH, fixture, NOW, OTHER, P1, type Fixture } from "./channel-work-fixture.ts";

let f: Fixture | null = null;
afterEach(async () => { await f?.close(); f = null; });
type Line = { termId: string; state: string; startsAt: string | null; explanation: string; missing: string[] };

describe("commercials (PRD §10, A15)", () => {
  it("reproduces the PRD example: maintenance starts on approval, the warranty does not delay billing, no invoice means unconfirmed", async () => {
    f = await fixture();
    let v = (await f.post(`/api/channels/${CH}/commercials/terms`, { phaseId: P1, kind: "maintenance", text: "Paid maintenance starts on approval of the finished phase", amountCents: 150_000, currency: "usd", trigger: "phase_approved", basis: "documented", refs: [{ kind: "document", ref: "signed", locator: "Schedule A §3", label: "Signed schedule" }] })).json;
    v = (await f.post(`/api/channels/${CH}/commercials/terms`, { phaseId: P1, kind: "warranty", text: "30-day defect warranty", trigger: "delivery", offsetDays: 30, dayBasis: "calendar", basis: "documented" })).json;
    await f.post(`/api/channels/${CH}/commercials/events`, { phaseId: P1, kind: "delivered", at: "2026-04-01", basis: "documented" });
    v = (await f.post(`/api/channels/${CH}/commercials/events`, { phaseId: P1, kind: "phase_approved", at: "2026-04-12", basis: "documented" })).json;
    const [maint, warranty] = v.lines as Line[];
    expect(v.terms[0]).toMatchObject({ amountCents: 150_000, currency: "USD", refs: [{ locator: "Schedule A §3" }] });
    expect(maint).toMatchObject({ state: "eligible", startsAt: "2026-04-12", missing: [] });
    expect(maint!.explanation).toBe("Paid maintenance ($1,500.00) starts Apr 12, 2026: client approval of the finished phase on Apr 12, 2026. DAVE has no invoice or receipt, so it can't confirm billing or payment.");
    expect(warranty).toMatchObject({ state: "expected", startsAt: "2026-04-01" });
    expect(warranty!.explanation).toContain("for 30 calendar days (to May 1, 2026)");
    expect(warranty!.explanation).toContain("A defect warranty does not delay billing.");
    expect(v.summary).toBe("Paid maintenance indicated start Apr 12, 2026. No invoice or receipt recorded, so DAVE can't confirm billing or payment.");
    expect(JSON.stringify(v)).not.toMatch(/unpaid|overdue/);

    // Invoiced but not yet past payment terms → invoiced; past them → due, never "unpaid".
    await f.post(`/api/channels/${CH}/commercials/terms`, { kind: "payment_terms", text: "Net 30", offsetDays: 30, basis: "documented" });
    v = (await f.post(`/api/channels/${CH}/commercials/events`, { termId: v.terms[0].id, kind: "invoiced", at: "2026-11-01", amountCents: 150_000, currency: "USD", basis: "owner_account" })).json;
    expect((v.lines as Line[])[0]!.state).toBe("due");
    expect((v.lines as Line[])[0]!.explanation).toContain("does not mean it is unpaid");
    const undo = listChanges(f.db, CH).find((c) => c.summary.startsWith("Recorded invoiced"))!;
    undoChange(f.db, CH, undo.id, NOW.toISOString());
    expect(((await f.get(`/api/channels/${CH}/commercials`)).json.lines as Line[])[0]!.state).toBe("eligible");
  });

  it("A15: each deal follows its own trigger; an unknown delivery date stays unknown", async () => {
    f = await fixture();
    const v = (await f.post(`/api/channels/${OTHER}/commercials/terms`, { kind: "maintenance", text: "Maintenance starts 30 days after final delivery", trigger: "days_after_delivery", offsetDays: 30, basis: "documented" })).json;
    expect(v.lines[0]).toMatchObject({ state: "unknown", startsAt: null, missing: ["final delivery date"] });
    expect(v.lines[0].explanation).toContain("no date is assumed");
    expect(v.summary).toContain("Paid maintenance start unknown: needs the final delivery date.");
    // The Northline channel's approval never leaks into Fieldstone's terms.
    await f.post(`/api/channels/${CH}/commercials/events`, { kind: "delivered", at: "2026-04-01", basis: "documented" });
    expect((await f.get(`/api/channels/${OTHER}/commercials`)).json.lines[0].state).toBe("unknown");
    // Business days skip weekends: Fri 2026-12-04 + 3 business days = Wed 2026-12-09.
    await f.post(`/api/channels/${OTHER}/commercials/events`, { kind: "delivered", at: "2026-12-04", basis: "owner_account" });
    const term = v.terms[0].id;
    const b = (await f.patch(`/api/channels/${OTHER}/commercials/terms/${term}`, { offsetDays: 3, dayBasis: "business" })).json;
    expect(b.lines[0]).toMatchObject({ startsAt: "2026-12-09", state: "eligible" });
    expect((await f.get(`/api/channels/${OTHER}/commercials`)).json.summary).not.toContain("unpaid");
  });

  it("validates input and extracts terms through the model, idempotently", async () => {
    f = await fixture();
    expect((await f.post(`/api/channels/${CH}/commercials/terms`, { kind: "fee", text: "Fee", amountCents: 12.5, basis: "documented" })).status).toBe(400);
    expect((await f.post(`/api/channels/${CH}/commercials/terms`, { kind: "fee", text: "Fee", currency: "dollars", basis: "documented" })).status).toBe(400);
    expect((await f.post(`/api/channels/${CH}/commercials/events`, { kind: "unpaid", basis: "documented" })).status).toBe(400);
    expect((await f.get(`/api/channels/${CH}/commercials`)).json.summary).toBe("No commercial terms recorded yet.");
    f.docs.set("signed", "Schedule A §2: fee USD 42,000 due on contract signature.");
    addSource(f.db, "cs-000000000000000000000031", "document", "signed", "Signed scope");
    f.replies.set("channel-commercials-extract", () => ({ terms: [
      { kind: "fee", text: "Phase 1 fee", amountCents: 4_200_000, currency: "USD", trigger: "contract_signed", documentId: "signed", clause: "Schedule A §2", agreed: true },
      { kind: "hosting", text: "Hosting", amountCents: 99.5, documentId: "signed", clause: "§9", agreed: false },
    ], notes: ["Support response time is open-ended."] }));
    const r = (await f.post(`/api/channels/${CH}/commercials/extract`, {})).json;
    expect(r.interpreted).toBe(true);
    expect(r.terms.map((t: { text: string; amountCents: number | null; basis: string }) => [t.text, t.amountCents, t.basis])).toEqual([["Phase 1 fee", 4_200_000, "documented"], ["Proposed, not signed: Hosting", null, "documented"]]);
    expect(r.terms[0].refs[0]).toMatchObject({ kind: "document", ref: "signed", locator: "Schedule A §2" });
    expect(r.lines[0]).toMatchObject({ state: "unknown", missing: ["contract signature date"] });
    expect(r.notes).toContain("Support response time is open-ended.");
    const again = (await f.post(`/api/channels/${CH}/commercials/extract`, {})).json;
    expect(again.terms).toHaveLength(2);
    expect(again.notes[0]).toBe("Nothing changed.");
    f.setConnected(false);
    expect((await f.post(`/api/channels/${CH}/commercials/extract`, {})).json.interpreted).toBe(false);
  });
});
