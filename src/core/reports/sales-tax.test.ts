import { afterAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { Ledger, manualConnection, type Actor } from "@/core/ledger";
import { manualAdapter } from "@/adapters/manual";
import { PaymentLineDraft } from "@/core/canonical";
import { app, closePools, hasDb, newBusiness, owner } from "../../../tests/helpers/db";
import { addSalesTaxRate, formatRate, listSalesTaxRates, parseRatePercent, setSalesTaxRateArchived, taxAt, updateSalesTaxRate } from "../sales-tax";
import { KEYS, NO_RATE, salesTaxEntries, salesTaxReport } from "./sales-tax";

describe("sales tax rates", () => {
  it("reads and shows rates to a thousandth of a percent", () => {
    expect(parseRatePercent("8.25")).toBe(8250);
    expect(parseRatePercent("9.375%")).toBe(9375);
    expect(parseRatePercent(" 7 ")).toBe(7000);
    expect(() => parseRatePercent("8.2501")).toThrow(/three decimals/);
    expect(() => parseRatePercent("101")).toThrow();
    expect([formatRate(8250), formatRate(9375), formatRate(7000)]).toEqual(["8.25%", "9.375%", "7%"]);
  });

  it("rounds tax half away from zero, and refunds the same way", () => {
    expect(taxAt(1800, 9375)).toBe(169); // 168.75
    expect(taxAt(1000, 6250)).toBe(63); // 62.5
    expect(taxAt(-1000, 6250)).toBe(-63);
  });

  it("keeps a rate on a taxable line or a tax line only", () => {
    const rate = randomUUID();
    expect(PaymentLineDraft.safeParse({ key: "1", kind: "product", amountMinor: 100, taxable: true, salesTaxRateId: rate }).success).toBe(true);
    expect(PaymentLineDraft.safeParse({ key: "1", kind: "sales_tax", amountMinor: 8, salesTaxRateId: rate }).success).toBe(true);
    expect(PaymentLineDraft.safeParse({ key: "1", kind: "product", amountMinor: 100, taxable: false, salesTaxRateId: rate }).success).toBe(false);
    expect(PaymentLineDraft.safeParse({ key: "1", kind: "tip", amountMinor: 100, taxable: true }).success).toBe(false);
  });
});

describe.skipIf(!hasDb)("sales tax over the ledger", () => {
  afterAll(closePools);
  const nov = { from: "2026-11-01", to: "2026-12-01" };

  async function member(businessId: string, role: "staff" | "accountant"): Promise<Actor> {
    const id = randomUUID();
    await owner().query("INSERT INTO auth.users (id, email) VALUES ($1, $2)", [id, `${role}-${id}@example.test`]);
    await owner().query("INSERT INTO memberships (business_id, user_id, role) VALUES ($1, $2, $3)", [businessId, id, role]);
    return { userId: id, businessId };
  }

  async function seeded() {
    const biz = await newBusiness();
    const actor = { userId: biz.ownerUserId, businessId: biz.businessId };
    const ledger = new Ledger(app());
    const [state, city] = await ledger.tx(actor, async (db) => [
      await addSalesTaxRate(db, biz.businessId, { name: "State", percent: "6.25" }),
      await addSalesTaxRate(db, biz.businessId, { name: "City and county", percent: "9.375" }),
    ]);
    const salesTaxCategory = (await owner().query(
      "SELECT category_id FROM category_defaults WHERE business_id = $1 AND purpose = 'payment_line:sales_tax'",
      [biz.businessId],
    )).rows[0].category_id;
    const p1 = randomUUID(), p2 = randomUUID();
    const bodies = [
      { // A massage (not taxable), oil at the city rate less a taxable discount, the tax, and a tip.
        entryType: "payment", entryId: p1, occurredAt: "2026-11-04T10:00:00-06:00",
        lines: [
          { kind: "service", amountMinor: 9000, taxable: false },
          { kind: "product", amountMinor: 2000, taxable: true, salesTaxRateId: city },
          { kind: "discount", amountMinor: -200, taxable: true, salesTaxRateId: city },
          { kind: "sales_tax", amountMinor: 169, salesTaxRateId: city },
          { kind: "tip", amountMinor: 1000 },
        ],
        tenders: [{ tender: "card", amountMinor: 11969 }],
      },
      { // Lotion at the state rate, refunded later in the month.
        entryType: "payment", entryId: p2, occurredAt: "2026-11-10T12:00:00-06:00",
        lines: [
          { kind: "product", amountMinor: 1000, taxable: true, salesTaxRateId: state },
          { kind: "sales_tax", amountMinor: 63, salesTaxRateId: state },
        ],
        tenders: [{ tender: "cash", amountMinor: 1063 }],
      },
      { // An older entry that doesn't say whether it was taxable.
        entryType: "payment", entryId: randomUUID(), occurredAt: "2026-11-12T12:00:00-06:00",
        lines: [{ kind: "service", amountMinor: 5000 }],
        tenders: [{ tender: "cash", amountMinor: 5000 }],
      },
      {
        entryType: "refund", entryId: randomUUID(), paymentEntryId: p2, occurredAt: "2026-11-20T12:00:00-06:00", tender: "cash",
        lines: [{ paymentLineKey: "1", amountMinor: 1000 }, { paymentLineKey: "2", amountMinor: 63 }],
      },
      { // Tax paid to the state: an expense in the sales tax category.
        entryType: "expense", entryId: randomUUID(), incurredOn: "2026-11-25", vendor: { name: "State Revenue Dept (fake)" },
        memo: "Sales tax, October 2026", lines: [{ categoryId: salesTaxCategory, amountMinor: 100 }],
      },
    ];
    const conn = manualConnection(biz.businessId);
    const inputs = [];
    for (const body of bodies) inputs.push(...(await manualAdapter.handleWebhook!({ headers: {}, body, authenticatedUserId: actor.userId }, conn)));
    expect((await ledger.ingest(actor, manualAdapter, conn, inputs)).failed).toEqual([]);
    return { biz, actor, ledger, state, city, salesTaxCategory };
  }

  it("saves the taxable flag and rate on each line", async () => {
    const { biz, state, city } = await seeded();
    const { rows } = await owner().query(
      `SELECT kind, taxable, sales_tax_rate_id FROM payment_lines WHERE business_id = $1 AND amount_minor IN (2000, -200, 169, 1000, 5000) ORDER BY amount_minor, kind`,
      [biz.businessId],
    );
    expect(rows).toEqual([
      { kind: "discount", taxable: true, sales_tax_rate_id: city },
      { kind: "sales_tax", taxable: null, sales_tax_rate_id: city },
      { kind: "product", taxable: true, sales_tax_rate_id: state },
      { kind: "tip", taxable: null, sales_tax_rate_id: null },
      { kind: "product", taxable: true, sales_tax_rate_id: city },
      { kind: "service", taxable: null, sales_tax_rate_id: null },
    ]);
  });

  it("splits sales by taxable status and rate, nets refunds, and ties tax to the rate", async () => {
    const { biz, actor, ledger, state, city } = await seeded();
    const r = await ledger.tx(actor, (db) => salesTaxReport(db, biz.businessId, nov));
    expect(r).toMatchObject({
      salesMinor: 9000 + 2000 - 200 + 1000 + 5000 - 1000,
      taxableMinor: 1800,
      nonTaxableMinor: 9000,
      notRecordedMinor: 5000,
      otherMinor: 1000,
      collectedMinor: 169,
      paidMinor: 100,
      owedAtEndMinor: 69,
      taxWithoutTaxableCount: 0,
    });
    expect(r.rates.map((x) => [x.rateId, x.taxableMinor, x.collectedMinor, x.expectedMinor, x.differenceMinor])).toEqual([
      [state, 0, 0, 0, 0],
      [city, 1800, 169, 169, 0],
    ]);
    expect(r.rates.some((x) => x.rateId === NO_RATE)).toBe(false);
  });

  it("every number's drill-down adds up to it", async () => {
    const { biz, actor, ledger, city } = await seeded();
    const r = await ledger.tx(actor, (db) => salesTaxReport(db, biz.businessId, nov));
    const total = async (key: string) =>
      (await ledger.tx(actor, (db) => salesTaxEntries(db, biz.businessId, nov, key))).entries.reduce((t, e) => t + e.amountMinor, 0);
    expect(await total(KEYS.sales)).toBe(r.salesMinor);
    expect(await total(KEYS.notRecorded)).toBe(r.notRecordedMinor);
    expect(await total(KEYS.paid)).toBe(r.paidMinor);
    expect(await total(KEYS.taxableAt(city))).toBe(1800);
    const paid = await ledger.tx(actor, (db) => salesTaxEntries(db, biz.businessId, nov, KEYS.paid));
    expect(paid.entries[0]).toMatchObject({ date: "2026-11-25", description: "State Revenue Dept (fake), Sales tax, October 2026" });
  });

  it("what's owed carries over from earlier periods", async () => {
    const { biz, actor, ledger } = await seeded();
    const dec = await ledger.tx(actor, (db) => salesTaxReport(db, biz.businessId, { from: "2026-12-01", to: "2027-01-01" }));
    expect(dec).toMatchObject({ collectedMinor: 0, paidMinor: 0, owedAtEndMinor: 69 });
  });

  it("deducts tax paid on the P&L only when collected tax counts in gross receipts", async () => {
    const { biz, actor, ledger } = await seeded();
    const { pnlReport } = await import("./pnl");
    let pnl = await ledger.tx(actor, (db) => pnlReport(db, biz.businessId, nov));
    expect(pnl.expenses.find((x) => x.name.startsWith("Sales tax paid"))).toBeUndefined();
    await owner().query("UPDATE business_tax_settings SET sales_tax_in_gross_receipts = true WHERE business_id = $1", [biz.businessId]);
    pnl = await ledger.tx(actor, (db) => pnlReport(db, biz.businessId, nov));
    expect(pnl.expenses.find((x) => x.name.startsWith("Sales tax paid"))?.amountMinor).toBe(100);
    expect(pnl.income.find((x) => x.name.startsWith("Sales tax collected"))?.amountMinor).toBe(169);
  });

  it("only an owner manages rates; front desk can read them; used rates keep their percentage", async () => {
    const { biz, actor, ledger, state, city } = await seeded();
    const desk = await member(biz.businessId, "staff");
    const acct = await member(biz.businessId, "accountant");
    expect((await ledger.tx(desk, (db) => listSalesTaxRates(db, biz.businessId))).map((r) => r.name)).toEqual(["State", "City and county"]);
    await expect(ledger.tx(desk, (db) => addSalesTaxRate(db, biz.businessId, { name: "Mine", percent: "1" }))).rejects.toThrow(/row-level security/);
    await expect(ledger.tx(acct, (db) => setSalesTaxRateArchived(db, biz.businessId, city, true))).rejects.toThrow(/Only an owner/);

    await expect(ledger.tx(actor, (db) => updateSalesTaxRate(db, biz.businessId, city, { name: "City", percent: "9.5" }))).rejects.toThrow(/can't change/);
    await ledger.tx(actor, (db) => updateSalesTaxRate(db, biz.businessId, city, { name: "City", percent: "9.375" }));
    await expect(ledger.tx(actor, (db) => addSalesTaxRate(db, biz.businessId, { name: "state ", percent: "5" }))).rejects.toThrow(/already a rate named/);

    // Retiring hides a rate from the form; the report still shows its sales.
    await ledger.tx(actor, (db) => setSalesTaxRateArchived(db, biz.businessId, city, true));
    expect((await ledger.tx(actor, (db) => listSalesTaxRates(db, biz.businessId))).map((r) => r.id)).toEqual([state]);
    const r = await ledger.tx(actor, (db) => salesTaxReport(db, biz.businessId, nov));
    expect(r.rates.find((x) => x.rateId === city)).toMatchObject({ name: "City", archived: true, taxableMinor: 1800 });

    const audit = await owner().query(
      "SELECT action FROM audit_log WHERE business_id = $1 AND table_name = 'sales_tax_rates' AND record_id = $2 ORDER BY id",
      [biz.businessId, city],
    );
    expect(audit.rows.map((a) => a.action)).toEqual(["insert", "update", "update"]);
  });

  it("the database refuses a taxable tip or a rate on a non-taxable line", async () => {
    const { biz, state } = await seeded();
    const line = (await owner().query("SELECT id FROM payment_lines WHERE business_id = $1 AND kind = 'tip'", [biz.businessId])).rows[0].id;
    await expect(owner().query("UPDATE payment_lines SET taxable = true WHERE id = $1", [line])).rejects.toThrow(/payment_lines_taxable_kind/);
    const svc = (await owner().query("SELECT id FROM payment_lines WHERE business_id = $1 AND kind = 'service' AND taxable = false", [biz.businessId])).rows[0].id;
    await expect(owner().query("UPDATE payment_lines SET sales_tax_rate_id = $2 WHERE id = $1", [svc, state])).rejects.toThrow(/payment_lines_rate_kind/);
  });
});
