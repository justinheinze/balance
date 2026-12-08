// Google Play's monthly earnings report: a paid app sold twice (one refunded),
// an in-app product, a yearly subscription and an adjustment. Fake data only.

import fs from "node:fs";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { runAdapterContract, type FixtureEnv } from "../../../tests/adapter-contract";
import type { Connection, RawEvent, UploadedFile } from "@/core/adapter";
import { CanonicalRecord, type PayoutDraft } from "@/core/canonical";
import { Ledger } from "@/core/ledger";
import { listApps } from "@/core/reports/apps";
import { app, closePools, hasDb, newBusiness } from "../../../tests/helpers/db";
import { googlePlayAdapter } from "./index";

const REPORT: UploadedFile = { name: "earnings_202611.csv", text: fs.readFileSync(path.join(__dirname, "fixtures", "earnings.csv"), "utf8") };
const biz = { businessId: "00000000-0000-4000-8000-00000000b131", currency: "USD", timeZone: "America/Chicago" };
const conn: Connection = { id: "00000000-0000-4000-8000-0000000000c3", businessId: biz.businessId, adapterKey: googlePlayAdapter.key, settings: {}, syncCursor: null };

const report = async (env: FixtureEnv) => {
  const connection = await env.makeConnection("Play store", {});
  return [{ connection, inputs: await googlePlayAdapter.parseFiles!([REPORT], connection, env.biz) }];
};

runAdapterContract({
  adapter: googlePlayAdapter,
  businessType: "software",
  fixture: report,
  snapshotFile: path.join(__dirname, "fixtures", "expected.json"),
  refund: {
    fixture: report, refundExternalId: "2026-11:refunds:com.example.samplenotes",
    expected: [{ paymentLineKey: "sale", amountMinor: 499 }, { paymentLineKey: "store_tax", amountMinor: 42 }],
  },
  payout: { fixture: report, payoutExternalId: "2026-11:deposit" },
});

async function records(files = [REPORT], currency = "USD") {
  const inputs = await googlePlayAdapter.parseFiles!(files, conn, { ...biz, currency });
  return {
    inputs,
    records: inputs.flatMap((input, i) => {
      const raw: RawEvent = { ...input, id: `00000000-0000-4000-8000-eeee0000001${i}`, businessId: biz.businessId, connectionId: conn.id, receivedAt: "2026-12-06T00:00:00Z" };
      return googlePlayAdapter.normalize(raw, { ...biz, connection: conn }).map((r) => CanonicalRecord.parse(r));
    }),
  };
}

describe("Google Play earnings report", () => {
  it("adds the month up by product, keeps no buyer details, and ties the payout to the cent", async () => {
    const { inputs, records: rs } = await records();
    expect(inputs.map((i) => i.externalId)).toEqual(["month:2026-11"]);
    expect(JSON.stringify(inputs)).not.toMatch(/GPA\.|fakephone|00000|"TX"/);
    const payout = rs.find((r) => r.type === "payout") as PayoutDraft;
    // 42.03 charged, 5.41 refunded, 5.25 in fees, 1.65 in tax kept, 1.00 adjustment.
    expect(payout).toMatchObject({ arrivalOn: "2026-12-15", grossMinor: 4203, refundsMinor: 541, feesMinor: 525 + 165 + 100, netMinor: 2872 });
    expect(payout.review).toMatch(/adjustment/);
    expect(payout.review).toMatch(/date is a guess/);
    const sale = (key: string) => rs.find((r) => r.type === "payment" && r.externalId === `2026-11:sales:${key}`);
    expect(sale("com.example.samplenotes")).toMatchObject({
      grossMinor: 1040, soldForYou: true, product: { key: "com.example.samplenotes", title: "Sample Notes (fake)" },
      lines: [{ kind: "digital_sale", amountMinor: 998 }, { kind: "store_tax", amountMinor: 42 }],
    });
    // In-app products and subscriptions are filed under the paid app's name.
    expect(sale("com.example.samplenotes:pro_upgrade")).toMatchObject({
      product: { title: "Pro upgrade (fake)", app: { key: "com.example.samplenotes", title: "Sample Notes (fake)" } }, lines: [{ kind: "in_app_purchase", amountMinor: 999 }],
    });
    expect(sale("com.example.samplenotes:plus")).toMatchObject({ lines: [{ kind: "subscription", amountMinor: 1999 }, { kind: "store_tax", amountMinor: 165 }] });
  });

  it("refuses another file and another currency", async () => {
    await expect(records([{ name: "x.csv", text: "a,b\n1,2\n" }])).rejects.toThrow(/earnings report/);
    await expect(records([REPORT], "EUR")).rejects.toThrow(/paid out in USD/);
  });
});

describe.skipIf(!hasDb)("Google Play in the books", () => {
  afterAll(closePools);

  it("makes one app with its purchases under it, and adds nothing the second time", async () => {
    const b = await newBusiness("Sample Apps (fake)", "software");
    const actor = { userId: b.ownerUserId, businessId: b.businessId };
    const ledger = new Ledger(app());
    const ctx = { businessId: b.businessId, currency: "USD", timeZone: "America/Chicago" };
    const connection = await ledger.createConnection(actor, googlePlayAdapter.key, googlePlayAdapter.displayName, {});
    const first = await ledger.ingest(actor, googlePlayAdapter, connection, await googlePlayAdapter.parseFiles!([REPORT], connection, ctx));
    expect(first.failed).toEqual([]);
    const apps = await ledger.tx(actor, (db) => listApps(db, b.businessId));
    expect(apps.map((a) => [a.name, a.products.length])).toEqual([["Sample Notes (fake)", 3]]);
    const again = await ledger.ingest(actor, googlePlayAdapter, connection, await googlePlayAdapter.parseFiles!([REPORT], connection, ctx));
    expect(again).toMatchObject({ inserted: 0, duplicates: 1 });
  });
});
