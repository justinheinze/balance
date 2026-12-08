// Paddle's payout reconciliation report: one payout with two sales, a refund
// and a wire fee, plus a sale not paid out yet. Fake data only.

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { runAdapterContract, type FixtureEnv } from "../../../tests/adapter-contract";
import type { Connection, RawEvent, UploadedFile } from "@/core/adapter";
import { CanonicalRecord, type PayoutDraft } from "@/core/canonical";
import { createPaddleAdapter, paddleAdapter } from "./index";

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

describe("Paddle feed with an API key", () => {
  const KEY = "pdl_sdbx_apikey_FAKEFAKEFAKEFAKEFAKE0000";
  const NOW = new Date("2026-12-01T12:00:00Z");

  /** A fake Paddle: a report that is ready after `pendingFor` checks. */
  function fake(opts: { pendingFor?: number; status?: number; csv?: string } = {}) {
    const calls: string[] = [];
    let checks = 0;
    let made: { filters: { name: string; operator: string; value: string }[] } | null = null;
    const f: typeof fetch = async (input, init) => {
      const url = new URL(String(input));
      calls.push(`${init?.method ?? "GET"} ${url.host}${url.pathname}`);
      const json = (data: unknown, status = 200) => new Response(JSON.stringify({ data }), { status });
      if (url.host === "reports.paddle.com") return new Response(opts.csv ?? REPORT.text, { status: 200 });
      expect(url.host).toBe("sandbox-api.paddle.com");
      expect((init?.headers as Record<string, string>).authorization).toBe(`Bearer ${KEY}`);
      if (opts.status) return json({}, opts.status);
      if (url.pathname === "/reports" && init?.method === "POST") {
        made = JSON.parse(String(init.body));
        return json({ id: "rep_fake01", status: "pending" }, 201);
      }
      if (url.pathname === "/reports") return json([]);
      if (url.pathname === "/reports/rep_fake01") return json({ id: "rep_fake01", status: ++checks > (opts.pendingFor ?? 0) ? "ready" : "pending" });
      if (url.pathname === "/reports/rep_fake01/download-url") return json({ url: "https://reports.paddle.com/payout-reconciliation-fake.csv" });
      return new Response("{}", { status: 404 });
    };
    return { fetch: f, calls, made: () => made };
  }
  const connection = (cursor: unknown = null): Connection =>
    ({ ...conn, settings: { currency: "USD", sandbox: true }, syncCursor: cursor, credentials: { apiKey: KEY } }) as Connection;
  const feed = (api: ReturnType<typeof fake>, at = NOW) => createPaddleAdapter({ fetch: api.fetch, now: () => at, wait: async () => {} });

  it("connects only with a key Paddle accepts", async () => {
    const done = await feed(fake()).connectWithKeys!({ apiKey: ` ${KEY} ` }, biz);
    expect(done).toMatchObject({ credentials: { apiKey: KEY }, displayName: "Paddle (sandbox data)", settings: { currency: "USD", sandbox: true } });
    expect(done.externalAccountRef).toMatch(/^key:[0-9a-f]{24}$/);
    await expect(feed(fake()).connectWithKeys!({ apiKey: "short" }, biz)).rejects.toThrow(/whole API key/);
    await expect(feed(fake({ status: 401 })).connectWithKeys!({ apiKey: KEY }, biz)).rejects.toThrow(/didn't accept/);
    await expect(feed(fake({ status: 403 })).connectWithKeys!({ apiKey: KEY }, biz)).rejects.toThrow(/Reports/);
  });

  it("asks for the report, reads it like an upload, and waits half a day before asking again", async () => {
    const api = fake({ pendingFor: 1 });
    const r = await feed(api).sync(connection(), null);
    expect(api.made()).toEqual({ type: "payout_reconciliation", filters: [{ name: "balance_movement_date", operator: "gte", value: "2025-10-23T00:00:00.000Z" }] });
    const uploaded = await paddleAdapter.parseFiles!([REPORT], conn, biz);
    expect(r.events).toEqual(uploaded);
    expect(r.nextCursor).toEqual({ since: NOW.toISOString() });
    // Three hours later: nothing asked.
    const again = fake();
    const later = await feed(again, new Date("2026-12-01T15:00:00Z")).sync(connection(r.nextCursor), r.nextCursor);
    expect(later.events).toEqual([]);
    expect(again.calls).toEqual([]);
  });

  it("leaves a report that isn't ready for the next sync", async () => {
    const slow = fake({ pendingFor: 99 });
    const first = await feed(slow).sync(connection(), null);
    expect(first.events).toEqual([]);
    expect(first.nextCursor).toMatchObject({ report: { id: "rep_fake01", askedAt: NOW.toISOString() } });
    const ready = fake();
    const second = await feed(ready, new Date("2026-12-01T13:00:00Z")).sync(connection(first.nextCursor), first.nextCursor);
    expect(ready.calls.some((c) => c.startsWith("POST"))).toBe(false);
    expect(second.events.map((e) => e.externalId)).toEqual(["payout:REF-FAKE-0001", "movement:txn_fakesalec0000000000000000"]);
    expect(second.nextCursor).toEqual({ since: NOW.toISOString() });
  });

  it("drops a payout whose period began before the report's reach", async () => {
    const api = fake();
    const cursor = { since: "2026-12-20T00:00:00.000Z" };
    // Reach starts Oct 11, after the fixture payout's period began (Oct 1).
    const r = await feed(api, new Date("2026-12-21T00:00:00Z")).sync(connection(cursor), cursor);
    expect(r.events.map((e) => e.externalId)).toEqual(["movement:txn_fakesalec0000000000000000"]);
  });

  it("does nothing for a connection made by uploading reports", async () => {
    const api = fake();
    const r = await feed(api).sync({ ...conn, syncCursor: null }, null);
    expect(r).toEqual({ events: [], nextCursor: null });
    expect(api.calls).toEqual([]);
  });
});
