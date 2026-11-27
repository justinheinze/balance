import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { runAdapterContract, type FixtureEnv } from "../../../tests/adapter-contract";
import { csvAdapter } from "./index";
import { bankMapping, paymentsMapping, payoutsMapping } from "./fixtures/mappings";
import type { Connection } from "@/core/adapter";

const fixture = (name: string) => fs.readFileSync(path.join(__dirname, "fixtures", name), "utf8");

async function upload(env: FixtureEnv, name: string, file: string, settings: Record<string, unknown>) {
  const connection = await env.makeConnection(name, settings);
  const inputs = await csvAdapter.parseFile!({ name: file, text: fixture(file) }, connection, env.biz);
  return { connection, inputs };
}

runAdapterContract({
  adapter: csvAdapter,
  fixture: async (env) => [
    await upload(env, "Processor payments", "payments.csv", paymentsMapping),
    await upload(env, "Processor deposits", "payouts.csv", payoutsMapping),
    await upload(env, "Operating checking", "bank.csv", bankMapping(await env.makeAccount("Operating", "1234"))),
  ],
  snapshotFile: path.join(__dirname, "fixtures", "expected.json"),
  payout: {
    fixture: async (env) => [
      await upload(env, "Processor payments", "payments.csv", paymentsMapping),
      await upload(env, "Processor deposits", "payouts.csv", payoutsMapping),
    ],
    payoutExternalId: "PO-77",
  },
});

describe("CSV import details", () => {
  const biz = { businessId: "b", currency: "USD", timeZone: "America/Chicago" };
  const conn = (settings: object): Connection => ({ id: "c", businessId: "b", adapterKey: "csv", settings: { ...settings }, syncCursor: null });
  const bank = conn(bankMapping("00000000-0000-4000-8000-000000000001"));
  const parse = (text: string, c = bank) => csvAdapter.parseFile!({ name: "x.csv", text }, c, biz);

  it("gives identical rows without an id column distinct, stable external ids", async () => {
    const events = await parse(fixture("bank.csv"));
    const linen = events.filter((e) => JSON.stringify(e.payload).includes("FRESH LINEN"));
    expect(linen).toHaveLength(2);
    expect(linen[0]!.externalId).not.toBe(linen[1]!.externalId);
    expect((await parse(fixture("bank.csv"))).map((e) => e.externalId)).toEqual(events.map((e) => e.externalId));
  });

  it("an overlapping later export adds only the rows that are new", async () => {
    const first = await parse(fixture("bank.csv"));
    const later = fixture("bank.csv") + "2026-11-06,FRESH LINEN CO,84.00,\n2026-11-08,LOCAL HARDWARE,12.50,\n";
    const second = await parse(later);
    const known = new Set(first.map((e) => e.externalId));
    expect(second.filter((e) => !known.has(e.externalId))).toHaveLength(2); // the third linen charge + hardware
  });

  it("masks account-like numbers before the row is stored", async () => {
    const events = await parse(fixture("bank.csv"));
    for (const e of events) expect(JSON.stringify(e.payload)).not.toMatch(/\d{8,}/);
    expect(JSON.stringify(events.at(-1)!.payload)).toContain("6789");
  });

  it("uses the id column when the mapping has one", async () => {
    const events = await parse(fixture("payments.csv"), conn(paymentsMapping));
    expect(events.map((e) => e.externalId)).toEqual(["TX-1001", "TX-1002", "TX-1003"]);
  });

  it("refuses a file missing a mapped column, naming it", async () => {
    await expect(parse("Date,Amount\n2026-11-01,5.00\n")).rejects.toThrow(/Posted Date/);
  });

  it("refuses to normalize a row whose lines do not add up to its total", async () => {
    const c = conn(paymentsMapping);
    const text = fixture("payments.csv").replace("$150.98", "$151.98");
    const [first] = await csvAdapter.parseFile!({ name: "x.csv", text }, c, biz);
    const raw = { ...first!, id: "r", businessId: "b", connectionId: "c", receivedAt: "2026-11-01T00:00:00Z" };
    expect(() => csvAdapter.normalize(raw, { ...biz, connection: c })).toThrow(/total/);
  });
});
