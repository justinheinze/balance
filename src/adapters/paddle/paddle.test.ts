// Paddle's payout reconciliation report: one payout with two sales, a refund
// and a wire fee, plus a sale not paid out yet. Fake data only.

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { runAdapterContract, type FixtureEnv } from "../../../tests/adapter-contract";
import type { Connection, RawEvent, UploadedFile } from "@/core/adapter";
import { CanonicalRecord, type PayoutDraft } from "@/core/canonical";
import { paddleAdapter } from "./index";

const REPORT: UploadedFile = { name: "payout_reconciliation.csv", text: fs.readFileSync(path.join(__dirname, "fixtures", "payout_reconciliation.csv"), "utf8") };
const biz = { businessId: "00000000-0000-4000-8000-00000000b130", currency: "USD", timeZone: "America/Chicago" };
const conn: Connection = { id: "00000000-0000-4000-8000-0000000000c2", businessId: biz.businessId, adapterKey: "paddle", settings: {}, syncCursor: null };

const report = async (env: FixtureEnv) => {
  const connection = await env.makeConnection("Paddle", {});
  return [{ connection, inputs: await paddleAdapter.parseFiles!([REPORT], connection, env.biz) }];
};

runAdapterContract({
  adapter: paddleAdapter,
  businessType: "software",
  fixture: report,
  snapshotFile: path.join(__dirname, "fixtures", "expected.json"),
  refund: {
    fixture: report, refundExternalId: "adj_fakerefund0000000000000001",
    expected: [{ paymentLineKey: "sale", amountMinor: 1100 }, { paymentLineKey: "store_tax", amountMinor: 100 }],
  },
  payout: { fixture: report, payoutExternalId: "payout:REF-FAKE-0001" },
});

async function records(files = [REPORT]) {
  const inputs = await paddleAdapter.parseFiles!(files, conn, biz);
  return {
    inputs,
    records: inputs.flatMap((input, i) => {
      const raw: RawEvent = { ...input, id: `00000000-0000-4000-8000-eeee0000000${i}`, businessId: biz.businessId, connectionId: conn.id, receivedAt: "2026-12-01T00:00:00Z" };
      return paddleAdapter.normalize(raw, { ...biz, connection: conn }).map((r) => CanonicalRecord.parse(r));
    }),
  };
}

describe("Paddle payout report", () => {
  it("groups rows by payout, keeps no customer details, and ties the payout to the cent", async () => {
    const { inputs, records: rs } = await records();
    expect(inputs.map((i) => i.externalId)).toEqual(["payout:REF-FAKE-0001", "movement:txn_fakesalec0000000000000000"]);
    expect(JSON.stringify(inputs)).not.toMatch(/@example|ctm_|10115/);
    const payout = rs.find((r) => r.type === "payout") as PayoutDraft;
    expect(payout).toMatchObject({ arrivalOn: "2026-11-15", grossMinor: 3600, refundsMinor: 1200, feesMinor: 785, netMinor: 1615 });
    const fees = rs.filter((r) => r.type === "fee");
    expect(fees.reduce((t, f) => t + (f.type === "fee" ? f.amountMinor : 0), 0)).toBe(785 + 80);
    expect(rs.find((r) => r.type === "payment" && r.externalId === "txn_fakesaleb0000000000000000"))
      .toMatchObject({ lines: [{ kind: "subscription", amountMinor: 2000 }, { kind: "store_tax", amountMinor: 400 }], tenders: [{ tender: "other" }] });
    expect(payout.review).toMatch(/swift fee/);
  });

  it("refuses another file, another currency, and an empty report", async () => {
    await expect(records([{ name: "x.csv", text: "a,b\n1,2\n" }])).rejects.toThrow(/payout reconciliation report/);
    await expect(paddleAdapter.parseFiles!([REPORT], conn, { ...biz, currency: "EUR" })).rejects.toThrow(/in USD/);
    const header = REPORT.text.split("\n")[0]!;
    await expect(records([{ name: "empty.csv", text: header + "\n" }])).rejects.toThrow(/no rows/);
  });
});
