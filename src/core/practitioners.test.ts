import { afterAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { Ledger, manualConnection, type Actor } from "@/core/ledger";
import { manualAdapter } from "@/adapters/manual";
import { app, closePools, hasDb, newBusiness, owner } from "../../tests/helpers/db";
import { classifyPayee, contractorPayments, practitionerSummary } from "./practitioners";
import { salesTaxReport } from "./reports/sales-tax";
import { pnlReport } from "./reports/pnl";

describe.skipIf(!hasDb)("practitioners and contractors", () => {
  afterAll(closePools);
  const nov = { from: "2026-11-01", to: "2026-12-01" };

  async function member(businessId: string, role: "staff" | "accountant"): Promise<Actor> {
    const id = randomUUID();
    await owner().query("INSERT INTO auth.users (id, email) VALUES ($1, $2)", [id, `${role}-${id}@example.test`]);
    await owner().query("INSERT INTO memberships (business_id, user_id, role) VALUES ($1, $2, $3)", [businessId, id, role]);
    return { userId: id, businessId };
  }

  // Two practitioners added from the Practitioners screen. In November:
  // Sam does a 90.00 massage with a 15.00 tip, and a 60.00 one with a 10.00 tip
  // that is refunded; Kai pays 400.00 room rent. Sam is paid 300.00 for work
  // (200.00 from a credit card) and 12.00 of tips; Kai is paid nothing.
  async function seeded() {
    const biz = await newBusiness();
    const b = biz.businessId;
    const actor = { userId: biz.ownerUserId, businessId: b };
    const ledger = new Ledger(app());
    const conn = manualConnection(b);
    const ingest = async (list: Record<string, unknown>[]) => {
      const inputs = [];
      for (const body of list) inputs.push(...(await manualAdapter.handleWebhook!({ headers: {}, body, authenticatedUserId: actor.userId }, conn)));
      const res = await ledger.ingest(actor, manualAdapter, conn, inputs);
      expect(res.failed).toEqual([]);
    };
    const sam = randomUUID(), kai = randomUUID();
    await ingest([
      { entryType: "party", entryId: sam, partyType: "practitioner", party: { name: "Sam Sample" } },
      { entryType: "party", entryId: kai, partyType: "practitioner", party: { name: "Kai Example" } },
    ]);
    const id = async (ext: string) => (await owner().query("SELECT id FROM parties WHERE business_id = $1 AND external_id = $2", [b, ext])).rows[0].id as string;
    const samId = await id(sam), kaiId = await id(kai);
    const second = randomUUID();
    await ingest([
      {
        entryType: "payment", entryId: randomUUID(), occurredAt: "2026-11-03T10:00:00-06:00",
        lines: [{ kind: "service", amountMinor: 9000, practitionerRef: `db:${samId}` }, { kind: "tip", amountMinor: 1500, practitionerRef: `db:${samId}` }],
        tenders: [{ tender: "card", amountMinor: 10500 }],
      },
      {
        entryType: "payment", entryId: second, occurredAt: "2026-11-05T10:00:00-06:00",
        lines: [{ kind: "service", amountMinor: 6000, practitionerRef: `db:${samId}` }, { kind: "tip", amountMinor: 1000, practitionerRef: `db:${samId}` }],
        tenders: [{ tender: "cash", amountMinor: 7000 }],
      },
      {
        entryType: "payment", entryId: randomUUID(), occurredAt: "2026-11-01T09:00:00-06:00",
        lines: [{ kind: "room_rent", amountMinor: 40000, practitionerRef: `db:${kaiId}` }],
        tenders: [{ tender: "transfer", amountMinor: 40000 }],
      },
      { // A tip with no practitioner named.
        entryType: "payment", entryId: randomUUID(), occurredAt: "2026-11-06T10:00:00-06:00",
        lines: [{ kind: "service", amountMinor: 5000 }, { kind: "tip", amountMinor: 500 }],
        tenders: [{ tender: "cash", amountMinor: 5500 }],
      },
    ]);
    await ingest([{
      entryType: "refund", entryId: randomUUID(), paymentEntryId: second, occurredAt: "2026-11-07T10:00:00-06:00", tender: "cash",
      lines: [{ paymentLineKey: "2", amountMinor: 1000 }],
    }]);
    const cat = async (key: string) => (await owner().query("SELECT id FROM categories WHERE business_id = $1 AND template_key = $2", [b, key])).rows[0].id as string;
    const card = (await owner().query(
      "INSERT INTO accounts (business_id, type, nickname, last_four, currency) VALUES ($1, 'credit_card', 'Business card', '4242', 'USD') RETURNING id", [b],
    )).rows[0].id as string;
    await ingest([
      { entryType: "expense", entryId: randomUUID(), incurredOn: "2026-11-15", vendorRef: `db:${samId}`, paymentAccountId: card, lines: [{ categoryId: await cat("exp_contractors"), amountMinor: 20000 }] },
      { entryType: "expense", entryId: randomUUID(), incurredOn: "2026-11-30", vendorRef: `db:${samId}`, lines: [{ categoryId: await cat("exp_contractors"), amountMinor: 10000 }] },
      { entryType: "expense", entryId: randomUUID(), incurredOn: "2026-11-30", vendorRef: `db:${samId}`, memo: "Tips paid out", lines: [{ categoryId: await cat("liab_tips"), amountMinor: 1200 }] },
      // A vendor paid as contract labor but not marked as a contractor.
      { entryType: "expense", entryId: randomUUID(), incurredOn: "2026-11-20", vendor: { name: "Guest Instructor (fake)" }, lines: [{ categoryId: await cat("exp_contractors"), amountMinor: 7500 }] },
    ]);
    return { b, actor, ledger, samId, kaiId };
  }

  it("totals services, tips, payouts and room rent per practitioner", async () => {
    const { b, actor, ledger, samId, kaiId } = await seeded();
    const r = await ledger.tx(actor, (db) => practitionerSummary(db, b, nov));
    const sam = r.rows.find((x) => x.id === samId)!, kai = r.rows.find((x) => x.id === kaiId)!;
    expect(sam).toMatchObject({ servicesMinor: 15000, tipsCollectedMinor: 1500, tipsPaidMinor: 1200, tipsOwedMinor: 300, paidMinor: 30000, roomRentMinor: 0 });
    expect(kai).toMatchObject({ servicesMinor: 0, roomRentMinor: 40000, tipsOwedMinor: 0 });
    expect(r.rows.find((x) => x.id === null)).toMatchObject({ name: "No practitioner named", tipsCollectedMinor: 500, tipsOwedMinor: 500 });
    // Tips owed carry forward: as of the end of December nothing new, still 3.00 for Sam.
    const dec = await ledger.tx(actor, (db) => practitionerSummary(db, b, { from: "2026-12-01", to: "2027-01-01" }));
    expect(dec.rows.find((x) => x.id === samId)).toMatchObject({ tipsCollectedMinor: 0, tipsOwedMinor: 300 });
  });

  it("lists contractors with card payments and tips apart, and flags contract labor to someone not marked", async () => {
    const { b, actor, ledger, samId } = await seeded();
    await ledger.tx(actor, (db) => classifyPayee(db, b, samId, { arrangement: "contractor", contractor: true, w9OnFile: true }));
    const r = await ledger.tx(actor, (db) => contractorPayments(db, b, nov));
    expect(r.contractors).toEqual([
      { id: samId, name: "Sam Sample", type: "practitioner", w9OnFile: true, paidMinor: 30000, paidByCardMinor: 20000, tipsPaidMinor: 1200 },
    ]);
    expect(r.unmarked.map((u) => [u.name, u.paidMinor])).toEqual([["Guest Instructor (fake)", 7500]]);
  });

  it("counts room rent as income, never as a sale", async () => {
    const { b, actor, ledger } = await seeded();
    const pnl = await ledger.tx(actor, (db) => pnlReport(db, b, nov));
    expect(pnl.income.find((r) => r.name === "Room rent from practitioners")?.amountMinor).toBe(40000);
    const tax = await ledger.tx(actor, (db) => salesTaxReport(db, b, nov));
    expect(tax.salesMinor).toBe(9000 + 6000 + 5000);
  });

  it("lets only an owner or bookkeeper set how someone is paid", async () => {
    const { b, actor, ledger, samId } = await seeded();
    const staff = await member(b, "staff");
    const accountant = await member(b, "accountant");
    const v = { arrangement: "contractor" as const, contractor: true, w9OnFile: true };
    await expect(ledger.tx(staff, (db) => classifyPayee(db, b, samId, v))).rejects.toThrow();
    await expect(ledger.tx(accountant, (db) => classifyPayee(db, b, samId, v))).rejects.toThrow();
    await ledger.tx(actor, (db) => classifyPayee(db, b, samId, { arrangement: "employee", contractor: false, w9OnFile: false }));
    const row = (await owner().query("SELECT pay_arrangement, is_1099_contractor, w9_on_file FROM parties WHERE id = $1", [samId])).rows[0];
    expect(row).toEqual({ pay_arrangement: "employee", is_1099_contractor: false, w9_on_file: false });
  });

  it("refuses a W-9 flag or pay arrangement on a client", async () => {
    const { b } = await seeded();
    const client = (await owner().query(
      `INSERT INTO parties (business_id, type, display_name, source, external_id, raw_event_id)
       SELECT business_id, 'client', 'Client (fake)', 'manual', 'c1', raw_event_id FROM parties WHERE business_id = $1 LIMIT 1 RETURNING id`, [b],
    )).rows[0].id;
    await expect(owner().query("UPDATE parties SET w9_on_file = true WHERE id = $1", [client])).rejects.toThrow(/parties_w9_type/);
    await expect(owner().query("UPDATE parties SET pay_arrangement = 'employee' WHERE id = $1", [client])).rejects.toThrow(/parties_pay_arrangement_type/);
  });
});
