import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { runAdapterContract, type FixtureEnv } from "../../../tests/adapter-contract";
import type { Connection, RawEvent, UploadedFile } from "@/core/adapter";
import { CanonicalRecord, type FeeDraft, type PaymentDraft, type PayoutDraft, type RefundDraft } from "@/core/canonical";
import { appleAdapter } from "./index";
import { mulDiv } from "./normalize";
import { kindOf, readPayments, readReport } from "./reports";

const file = (name: string): UploadedFile => ({ name, text: fs.readFileSync(path.join(__dirname, "fixtures", name), "utf8") });
const ALL = ["report_US.txt", "report_EU.txt", "financial_report.csv"].map(file);
const biz = { businessId: "00000000-0000-4000-8000-00000000b12e", currency: "USD", timeZone: "America/Chicago" };
const answers = { commissionBps: 1500, depositOn: "2026-12-31" };
const conn = (settings: Record<string, unknown> = answers): Connection =>
  ({ id: "00000000-0000-4000-8000-0000000000c0", businessId: biz.businessId, adapterKey: appleAdapter.key, settings, syncCursor: null });

async function records(files = ALL, settings: Record<string, unknown> = answers) {
  const c = conn(settings);
  const inputs = await appleAdapter.parseFiles!(files, c, biz);
  return inputs.flatMap((input, i) => {
    const raw: RawEvent = { ...input, id: `00000000-0000-4000-8000-eeee0000000${i}`, businessId: biz.businessId, connectionId: c.id, receivedAt: "2026-12-01T00:00:00Z" };
    return appleAdapter.normalize(raw, { ...biz, connection: c }).map((r) => CanonicalRecord.parse(r));
  });
}

const month = async (env: FixtureEnv) => {
  const connection = await env.makeConnection("Apple App Store", answers);
  return [{ connection, inputs: await appleAdapter.parseFiles!(ALL, connection, env.biz) }];
};

runAdapterContract({
  adapter: appleAdapter,
  businessType: "software",
  fixture: month,
  snapshotFile: path.join(__dirname, "fixtures", "expected.json"),
  refund: { fixture: month, refundExternalId: "2026-11-29:returns:SAMPLEAPP1", expected: [{ paymentLineKey: "sale", amountMinor: 1000 }] },
  payout: { fixture: month, payoutExternalId: "2026-11-29:deposit" },
});

describe("reading App Store financial reports", () => {
  it("reads report rows, returns as negative quantities", () => {
    const rows = readReport(file("report_US.txt"));
    expect(rows).toHaveLength(4);
    expect(rows[2]).toMatchObject({ productId: "SAMPLEAPP1", quantity: -1, partner: -850, customer: -1000, kind: "digital_sale" });
  });

  it("reads the payments file's regions and skips its totals", () => {
    expect(readPayments(file("financial_report.csv"))).toEqual([
      { currency: "USD", earned: 9860, owed: 9860, proceeds: 9860, bankCurrency: "USD" },
      { currency: "EUR", earned: 3396, owed: 3396, proceeds: 3566, bankCurrency: "USD" },
    ]);
  });

  it("tells sale kinds apart by product type", () => {
    expect(["1F", "1", "IA1", "IA9", "FI1", "IAY", "IAC"].map(kindOf)).toEqual([
      "digital_sale", "digital_sale", "in_app_purchase", "in_app_purchase", "in_app_purchase", "subscription", "subscription",
    ]);
  });

  it("rounds integer products halves away from zero", () => {
    expect(mulDiv(5, 1, 2)).toBe(3);
    expect(mulDiv(-5, 1, 2)).toBe(-3);
    expect(mulDiv(4796, 3566, 3396)).toBe(5036);
  });
});

describe("one store month in the books", () => {
  it("splits tax from commission with the rate and ties the deposit to the bank", async () => {
    const rs = await records();
    const pay = (id: string) => rs.find((r): r is PaymentDraft => r.type === "payment" && r.externalId === `2026-11-29:sales:${id}`)!;
    // 10 × $10 in the US, and 4 × €11.99 with VAT in Germany at 1.05 to the dollar.
    expect(pay("SAMPLEAPP1").lines).toEqual([
      { key: "sale", kind: "digital_sale", amountMinor: 14195, quantity: 1 },
      { key: "store_tax", kind: "store_tax", amountMinor: 841, quantity: 1 },
    ]);
    expect(pay("SAMPLEPRO").lines).toEqual([{ key: "sale", kind: "in_app_purchase", amountMinor: 2000, quantity: 1 }]);
    expect(pay("SAMPLESUB").lines[0]!.kind).toBe("subscription");

    const fee = (id: string) => rs.find((r): r is FeeDraft => r.type === "fee" && r.externalId === id)?.amountMinor;
    expect(fee("2026-11-29:commission:SAMPLEAPP1")).toBe(1979); // 15% of the price before tax, less 15% of the return
    expect(fee("2026-11-29:store_tax:SAMPLEAPP1")).toBe(841);
    expect(fee("2026-11-29:commission:SAMPLEPRO")).toBe(300);

    const payout = rs.find((r): r is PayoutDraft => r.type === "payout")!;
    expect(payout).toMatchObject({ arrivalOn: "2026-12-31", grossMinor: 17636, refundsMinor: 1000, feesMinor: 3210, netMinor: 13426 });
    expect(payout.review).toBeUndefined();
    expect(payout.itemRefs!.payments).toHaveLength(3);
  });

  it("turns tax withheld by the store into a fee and asks for a look", async () => {
    const withheld = { name: "financial_report.csv", text: file("financial_report.csv").text
      .replace('"98.60","1.00000","98.60"', '"88.60","1.00000","88.60"').replace('"0","0","0","98.60"', '"0","0","-10.00","88.60"').replace('"134.26"', '"124.26"') };
    const rs = await records([ALL[0]!, ALL[1]!, withheld]);
    const payout = rs.find((r): r is PayoutDraft => r.type === "payout")!;
    expect(payout.netMinor).toBe(12426);
    expect(rs.find((r) => r.type === "fee" && r.externalId === "2026-11-29:adjustments")).toMatchObject({ amountMinor: 1000 });
    expect(payout.review).toMatch(/ask your preparer/);
  });

  it("works without the payments file when every sale is in the books' currency", async () => {
    const rs = await records([ALL[0]!]);
    const payout = rs.find((r): r is PayoutDraft => r.type === "payout")!;
    expect(payout.netMinor).toBe(9860);
    expect(payout.review).toMatch(/without the payments file/);
  });

  it("asks for the payments file when sales are in other currencies", async () => {
    await expect(records([ALL[0]!, ALL[1]!])).rejects.toThrow(/payments file/);
  });

  it("puts returns of a product with no sales against the month's biggest sale", async () => {
    const only = { name: "r.txt", text: file("report_US.txt").text.replace("SAMPLESUB\tSAMPLESUB\t3\t1.70\t5.10", "SAMPLESUB\tSAMPLESUB\t-1\t1.70\t-1.70").replace("\tS\t1000000001\tSample Apps LLC (fake)\tSample Notes Plus", "\tR\t1000000001\tSample Apps LLC (fake)\tSample Notes Plus") };
    const rs = await records([only]);
    const refund = rs.find((r): r is RefundDraft => r.type === "refund" && r.externalId === "2026-11-29:returns:SAMPLESUB")!;
    expect(refund.paymentRef).toBe("2026-11-29:sales:SAMPLEAPP1");
    expect(refund.review).toMatch(/no sales this month/);
    const payout = rs.find((r): r is PayoutDraft => r.type === "payout")!;
    expect(payout.netMinor).toBe(8500 + 1700 - 850 - 170);
  });

  it("refuses files from two months, other files, and missing answers", async () => {
    const later = { name: "dec.txt", text: file("report_EU.txt").text.replaceAll("11/29/2026", "12/27/2026").replaceAll("11/02/2026", "11/30/2026") };
    await expect(records([ALL[0]!, later, ALL[2]!])).rejects.toThrow(/more than one month/);
    await expect(records([ALL[0]!, { name: "notes.txt", text: "hello" }])).rejects.toThrow(/isn't a financial report/);
    await expect(records(ALL, {})).rejects.toThrow(/commission rate/);
  });
});
