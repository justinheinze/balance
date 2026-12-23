// The automatic App Store feed against a fake API: keys, the signed token,
// monthly downloads, months that wait for the payments file, and never
// replacing a month the owner brought in by hand. Fake data only.

import fs from "node:fs";
import path from "node:path";
import { generateKeyPairSync, randomBytes, randomUUID, verify } from "node:crypto";
import { gzipSync, strToU8 } from "fflate";
import { afterAll, describe, expect, it } from "vitest";
import type { Connection } from "@/core/adapter";
import { connectWithKeys, setCommissionRate, syncConnection, type SecretKey } from "@/core/connections";
import { Ledger, manualConnection, type Actor } from "@/core/ledger";
import { manualAdapter } from "../manual";
import { listApps, moveProduct, renameApp } from "@/core/reports/apps";
import { app, closePools, hasDb, newBusiness, owner } from "../../../tests/helpers/db";
import { API_BASE, checkKeys, fiscalPeriod, salesSummary, token } from "./api";
import { createAppleAdapter, WaitingMonth } from "./index";

const fixture = (name: string) => fs.readFileSync(path.join(__dirname, "fixtures", name), "utf8");
const NOW = new Date("2026-12-10T12:00:00Z");
const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const KEYS = {
  issuerId: "00000000-0000-4000-8000-00000000a551",
  keyId: "FAKEKEY123",
  privateKey: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
  vendorNumber: "80000000",
};

/** The fixture month moved to another fiscal month (October ends Oct 31 in this fake calendar). */
const shift = (text: string, from: [string, string], to: [string, string]) => text.replaceAll(from[0], to[0]).replaceAll(from[1], to[1]);
const NOV: [string, string] = ["11/02/2026", "11/29/2026"];
const OCT: [string, string] = ["10/05/2026", "10/31/2026"];

/** A fake API: October has US sales only, November has euro sales too, other months have no report. */
const SUMMARY = [
  "Provider\tSKU\tTitle\tProduct Type Identifier\tUnits\tParent Identifier\tSubscription\tPeriod",
  "APPLE\tSAMPLEAPP1\tSample Notes (fake)\t1F\t10\t \t \t ",
  "APPLE\tSAMPLEPRO\tSample Notes Pro (fake)\tIA1\t5\tSAMPLEAPP1\t \t ",
  "APPLE\tSAMPLESUB\tSample Notes Plus (fake)\tIAY\t3\tSAMPLEAPP1\tNew\t1 Year",
].join("\n");

function fakeApi(opts: { status?: number; summary?: boolean; usOnly?: boolean } = {}) {
  const calls: { period: string; auth: string }[] = [];
  const summaryMonths: string[] = [];
  // Keyed as Apple does, by fiscal year and period: 2027-01 is October 2026.
  const reports: Record<string, string> = {
    "2027-01": shift(fixture("report_US.txt"), NOV, OCT),
    "2027-02": opts.usOnly ? fixture("report_US.txt") : fixture("report_US.txt") + "\n" + fixture("report_EU.txt").split(/\r?\n/).slice(1).join("\n"),
  };
  const f: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    if (url.pathname === "/v1/salesReports") {
      expect(url.searchParams.get("filter[frequency]")).toBe("MONTHLY");
      expect(url.searchParams.get("filter[reportSubType]")).toBe("SUMMARY");
      expect(url.searchParams.get("filter[reportType]")).toBe("SALES");
      const date = url.searchParams.get("filter[reportDate]")!;
      summaryMonths.push(date);
      // Apple refuses any other version, and a monthly date with a day in it.
      const refuse = (detail: string) => new Response(JSON.stringify({ errors: [{ status: "400", detail }] }), { status: 400 });
      if (url.searchParams.get("filter[version]") !== "1_0") return refuse("The latest version for this report is 1_0.");
      if (!/^\d{4}-\d{2}$/.test(date)) return refuse("Invalid combination of date type and date.");
      if (!opts.summary) return new Response("{}", { status: 403 });
      return new Response(Buffer.from(gzipSync(strToU8(SUMMARY))), { status: 200 });
    }
    expect(url.origin + url.pathname).toBe(`${API_BASE}/v1/financeReports`);
    expect(url.searchParams.get("filter[reportType]")).toBe("FINANCIAL");
    expect(url.searchParams.get("filter[regionCode]")).toBe("ZZ");
    expect(url.searchParams.get("filter[vendorNumber]")).toMatch(/^\d{8,9}$/);
    const period = url.searchParams.get("filter[reportDate]")!;
    calls.push({ period, auth: String((init?.headers as Record<string, string>).authorization) });
    if (opts.status) return new Response("{}", { status: opts.status });
    const text = reports[period];
    if (!text) return new Response(JSON.stringify({ errors: [{ status: "404", code: "NOT_FOUND" }] }), { status: 404 });
    return new Response(Buffer.from(gzipSync(strToU8(text))), { status: 200, headers: { "content-type": "application/a-gzip" } });
  };
  return { fetch: f, calls, summaryMonths };
}

const biz = { businessId: "00000000-0000-4000-8000-00000000b12f", currency: "USD", timeZone: "America/Chicago" };
const conn = (cursor: unknown = null): Connection => ({
  id: "00000000-0000-4000-8000-0000000000c1", businessId: biz.businessId, adapterKey: "apple_app_store",
  settings: { commissionBps: 1500, currency: "USD", startMonth: "2025-12" }, syncCursor: cursor, credentials: KEYS,
});

describe("the sales summary request", () => {
  it("asks for the version and date form Apple accepts", async () => {
    const api = fakeApi({ summary: true });
    expect(await salesSummary(api.fetch, KEYS, "2026-11", NOW)).toBe(SUMMARY);
    expect(api.summaryMonths).toEqual(["2026-11"]);
    // A refused request gives no summary.
    expect(await salesSummary(api.fetch, KEYS, "2026-11-01", NOW)).toBeNull();
  });
});

describe("App Store keys", () => {
  it("checks each key's shape in plain words before any call", () => {
    expect(() => checkKeys({ ...KEYS, issuerId: "nope" })).toThrow(/issuer ID/);
    expect(() => checkKeys({ ...KEYS, keyId: "abc" })).toThrow(/key ID/);
    expect(() => checkKeys({ ...KEYS, vendorNumber: "V-1" })).toThrow(/vendor number/);
    expect(() => checkKeys({ ...KEYS, privateKey: "not a key" })).toThrow(/\.p8/);
    expect(() => checkKeys({ ...KEYS, privateKey: "-----BEGIN PRIVATE KEY-----\nAAAA\n-----END PRIVATE KEY-----" })).toThrow(/couldn't be read/);
    expect(checkKeys({ ...KEYS, keyId: " fakekey123 " }).keyId).toBe("FAKEKEY123");
  });

  it("signs a short-lived ES256 token the store can verify", () => {
    const jwt = token(KEYS, NOW);
    const [h, p, s] = jwt.split(".");
    expect(JSON.parse(Buffer.from(h!, "base64url").toString())).toEqual({ alg: "ES256", kid: "FAKEKEY123", typ: "JWT" });
    const body = JSON.parse(Buffer.from(p!, "base64url").toString());
    expect(body).toMatchObject({ iss: KEYS.issuerId, aud: "appstoreconnect-v1" });
    expect(body.exp - body.iat).toBeLessThanOrEqual(20 * 60);
    const ok = verify("sha256", Buffer.from(`${h}.${p}`), { key: publicKey, dsaEncoding: "ieee-p1363" }, Buffer.from(s!, "base64url"));
    expect(ok).toBe(true);
  });

  it("connects only when the store accepts the key", async () => {
    const api = fakeApi();
    const good = createAppleAdapter({ fetch: api.fetch, now: () => NOW });
    const done = await good.connectWithKeys!(KEYS, biz);
    expect(done).toMatchObject({ externalAccountRef: "vendor:80000000", settings: { currency: "USD", startMonth: "2025-12" } });
    expect(api.calls.map((c) => c.period)).toEqual(["2027-02"]); // November 2026
    await expect(createAppleAdapter({ fetch: fakeApi({ status: 401 }).fetch, now: () => NOW }).connectWithKeys!(KEYS, biz)).rejects.toThrow(/didn't accept/);
    await expect(createAppleAdapter({ fetch: fakeApi({ status: 403 }).fetch, now: () => NOW }).connectWithKeys!(KEYS, biz)).rejects.toThrow(/Finance role/);
  });
});

describe("Apple's fiscal periods", () => {
  it("counts periods from October, in the fiscal year that ends the next September", () => {
    expect(["2026-09", "2026-10", "2026-11", "2026-12", "2027-01", "2027-09", "2027-10"].map(fiscalPeriod))
      .toEqual(["2026-12", "2027-01", "2027-02", "2027-03", "2027-04", "2027-12", "2028-01"]);
    expect(() => fiscalPeriod("2026-13")).toThrow(/Not a month/);
  });
});

describe("monthly downloads", () => {
  it("records a month in the books' currency, and keeps a month with other currencies waiting", async () => {
    const api = fakeApi();
    const apple = createAppleAdapter({ fetch: api.fetch, now: () => NOW });
    const r = await apple.sync(conn(), null);
    // Dec 2025 through Nov 2026, as Apple's periods; no-report months long past count as no sales.
    expect(api.calls.map((c) => c.period)).toEqual([
      "2026-03", "2026-04", "2026-05", "2026-06", "2026-07", "2026-08", "2026-09", "2026-10", "2026-11", "2026-12", "2027-01", "2027-02",
    ]);
    // The sales summary goes by the calendar month.
    expect(api.summaryMonths).toEqual(["2026-10", "2026-11"]);
    expect(api.calls[0]!.auth).toMatch(/^Bearer [\w-]+\.[\w-]+\.[\w-]+$/);
    expect(r.nextCursor).toEqual({ through: "2026-11", fiscal: true });
    expect(r.events.map((e) => [e.externalId, e.skipIfStored])).toEqual([
      ["month:2026-10-31", ["month:2026-10-31"]],
      ["report:2026-11-29", ["month:2026-11-29", "report:2026-11-29"]],
    ]);

    // October: deposit date guessed, with a note to match it.
    const oct = apple.normalize({ ...r.events[0]!, id: randomUUID(), businessId: biz.businessId, connectionId: null, receivedAt: NOW.toISOString() }, { ...biz, connection: conn() });
    const payout = oct.find((x) => x.type === "payout")!;
    expect(payout).toMatchObject({ arrivalOn: "2026-12-03", netMinor: 9860 });
    expect((payout as { review?: string }).review).toMatch(/date is a guess/);

    // November waits, with its report kept for when the payments file comes.
    const waiting = WaitingMonth.parse(r.events[1]!.payload);
    expect(waiting).toMatchObject({ currencies: ["EUR"], resolvedBy: "month:2026-11-29", label: "Month ending Nov 29, 2026" });
    expect(apple.normalize({ ...r.events[1]!, id: randomUUID(), businessId: biz.businessId, connectionId: null, receivedAt: NOW.toISOString() }, { ...biz, connection: conn() })).toEqual([]);

    // With the payments file, the kept report becomes the full month, tied to the deposit.
    const inputs = await apple.parseFiles!([...waiting.files, { name: "financial_report.csv", text: fixture("financial_report.csv") }],
      { ...conn(), settings: { commissionBps: 1500, depositOn: "2027-01-02" } }, biz);
    expect(inputs.map((i) => i.externalId)).toEqual(["month:2026-11-29"]);
    const nov = apple.normalize({ ...inputs[0]!, id: randomUUID(), businessId: biz.businessId, connectionId: null, receivedAt: NOW.toISOString() }, { ...biz, connection: conn() });
    expect(nov.find((x) => x.type === "payout")).toMatchObject({ arrivalOn: "2027-01-02", netMinor: 13426 });
  });

  it("picks up from the cursor and waits for a month that isn't out yet", async () => {
    const api = fakeApi();
    const at = (iso: string, cursor: unknown) => createAppleAdapter({ fetch: api.fetch, now: () => new Date(iso) }).sync(conn(cursor), cursor);
    const nov = { through: "2026-11", fiscal: true };
    expect(await at("2026-12-10T12:00:00Z", nov)).toEqual({ events: [], nextCursor: nov });
    expect(api.calls).toEqual([]);

    // December 2026's report isn't out on Jan 6, 2027: stop there and try again next time.
    expect((await at("2027-01-06T12:00:00Z", nov)).nextCursor).toEqual(nov);
    expect(api.calls.map((c) => c.period)).toEqual(["2027-03"]);

    // Still none 45 days after December ended: it had no sales. January isn't given up yet.
    expect((await at("2027-02-16T12:00:00Z", nov)).nextCursor).toEqual({ through: "2026-12", fiscal: true });
  });

  it("leaves a month alone until its sales summary is due", async () => {
    const api = fakeApi({ summary: true });
    const oct = { through: "2026-10", fiscal: true };
    const at = (iso: string) => createAppleAdapter({ fetch: api.fetch, now: () => new Date(iso) }).sync(conn(oct), oct);
    // The financial report can be out before the summary, which comes five days after the month.
    expect(await at("2026-12-05T12:00:00Z")).toEqual({ events: [], nextCursor: oct });
    expect(api.calls).toEqual([]);
    expect((await at("2026-12-06T12:00:00Z")).events.map((e) => e.externalId)).toEqual(["report:2026-11-29"]);
  });

  it("goes back three months, once, for a cursor from before it asked by fiscal period", async () => {
    const api = fakeApi();
    const apple = createAppleAdapter({ fetch: api.fetch, now: () => NOW });
    const old = { through: "2026-11" };
    const r = await apple.sync(conn(old), old);
    // Up to August 2026 was really asked for. September, October and November weren't.
    expect(api.calls.map((c) => c.period)).toEqual(["2026-12", "2027-01", "2027-02"]);
    expect(r.events.map((e) => e.externalId)).toEqual(["month:2026-10-31", "report:2026-11-29"]);
    expect(r.nextCursor).toEqual({ through: "2026-11", fiscal: true });

    api.calls.length = 0;
    await apple.sync(conn(r.nextCursor), r.nextCursor);
    expect(api.calls).toEqual([]);
  });

  it("asks for new keys when the store stops accepting them", async () => {
    const apple = createAppleAdapter({ fetch: fakeApi({ status: 401 }).fetch, now: () => NOW });
    await expect(apple.sync(conn(), null)).rejects.toThrow(/didn't accept/);
  });
});

describe.skipIf(!hasDb)("App Store feed in the books", () => {
  afterAll(closePools);

  it("connects with keys, keeps them encrypted, and never replaces a month brought in by hand", async () => {
    const b = await newBusiness("Sample Apps (fake)", "software");
    const ledger = new Ledger(app());
    const actor: Actor = { userId: b.ownerUserId, businessId: b.businessId };
    const keys: SecretKey[] = [{ id: "test", key: randomBytes(32) }];
    const api = fakeApi();
    const apple = createAppleAdapter({ fetch: api.fetch, now: () => NOW });
    const ctx = { businessId: b.businessId, currency: "USD", timeZone: "America/Chicago" };

    // October brought in by hand first, with its real deposit date, on the upload connection.
    const upload = await ledger.createConnection(actor, apple.key, apple.displayName, { commissionBps: 1500 });
    const oct = await apple.parseFiles!([{ name: "oct.txt", text: shift(fixture("report_US.txt"), NOV, OCT) }],
      { ...upload, settings: { commissionBps: 1500, depositOn: "2026-12-01" } }, ctx);
    await ledger.ingest(actor, apple, upload, oct);

    const vendor = String(10_000_000 + Math.floor(Math.random() * 89_999_999));
    const id = await ledger.tx(actor, (db) => connectWithKeys(db, keys, apple, ctx, { ...KEYS, vendorNumber: vendor }, { commissionBps: 1500 }));
    expect(id).toBe(upload.id); // the upload connection, now with keys
    const row = (await owner().query("SELECT status, external_account_ref, settings FROM connections WHERE id = $1", [id])).rows[0];
    expect(row).toMatchObject({ status: "active", external_account_ref: `vendor:${vendor}`, settings: { commissionBps: 1500, currency: "USD", startMonth: "2025-12" } });
    const secret = (await owner().query("SELECT ciphertext FROM connection_secrets WHERE connection_id = $1", [id])).rows[0];
    expect(secret.ciphertext.toString("latin1")).not.toContain("PRIVATE KEY");

    // A key the store refuses stores nothing.
    const refused = createAppleAdapter({ fetch: fakeApi({ status: 401 }).fetch, now: () => NOW });
    await expect(ledger.tx(actor, (db) => connectWithKeys(db, keys, refused, ctx, { ...KEYS, vendorNumber: "9" + vendor }))).rejects.toThrow();
    expect((await owner().query("SELECT count(*)::int AS n FROM connections WHERE business_id = $1", [b.businessId])).rows[0].n).toBe(1);

    const deps = {
      ledger, keys, adapterFor: () => apple,
      entry: { adapter: manualAdapter, connection: manualConnection(b.businessId) },
    };
    const s = await syncConnection(deps, actor, id);
    // October skipped (already brought in), November kept waiting.
    expect(s).toMatchObject({ ok: true, ingest: { inserted: 1, duplicates: 1, failed: 0 } });
    const payouts = (await owner().query("SELECT arrival_on::text AS d FROM payouts WHERE business_id = $1", [b.businessId])).rows;
    expect(payouts).toEqual([{ d: "2026-12-01" }]);
    const waiting = (await owner().query("SELECT external_id FROM raw_events WHERE business_id = $1 AND payload ? 'waitingFor'", [b.businessId])).rows;
    expect(waiting).toEqual([{ external_id: "report:2026-11-29" }]);

    // Syncing again downloads nothing new.
    api.calls.length = 0;
    expect(await syncConnection(deps, actor, id)).toMatchObject({ ok: true, ingest: { inserted: 0 } });
    expect(api.calls).toEqual([]);
  });

  it("uses a changed commission rate for the months it records next, and leaves recorded months alone", async () => {
    const b = await newBusiness("Sample Apps (fake)", "software");
    const ledger = new Ledger(app());
    const actor: Actor = { userId: b.ownerUserId, businessId: b.businessId };
    const keys: SecretKey[] = [{ id: "test", key: randomBytes(32) }];
    const ctx = { businessId: b.businessId, currency: "USD", timeZone: "America/Chicago" };
    let today = new Date("2026-11-20T12:00:00Z");
    const apple = createAppleAdapter({ fetch: fakeApi({ usOnly: true }).fetch, now: () => today });
    const deps = { ledger, keys, adapterFor: () => apple, entry: { adapter: manualAdapter, connection: manualConnection(b.businessId) } };
    const vendor = String(10_000_000 + Math.floor(Math.random() * 89_999_999));
    const id = await ledger.tx(actor, (db) => connectWithKeys(db, keys, apple, ctx, { ...KEYS, vendorNumber: vendor }, { commissionBps: 1500 }));
    // Each month as stored, with the rate it was recorded with and the commission in the books.
    const months = async () => (await owner().query(
      `SELECT r.id, r.external_id AS month, (r.payload->>'commissionBps')::int AS bps, sum(f.amount_minor)::int AS commission
         FROM raw_events r JOIN fees f ON f.raw_event_id = r.id AND f.external_id LIKE '%:commission:%' AND f.voided_at IS NULL
        WHERE r.business_id = $1 GROUP BY r.id ORDER BY r.external_id`, [b.businessId])).rows;

    expect(await syncConnection(deps, actor, id)).toMatchObject({ ok: true, ingest: { inserted: 1, failed: 0 } });
    const before = await months();
    expect(before).toEqual([{ id: expect.any(String), month: "month:2026-10-31", bps: 1500, commission: 1740 }]);

    await ledger.tx(actor, (db) => setCommissionRate(db, () => apple, b.businessId, id, "3000"));
    // The rest of the connection's settings stay, and nothing is recorded by the change itself.
    const settings = (await owner().query("SELECT settings FROM connections WHERE id = $1", [id])).rows[0].settings;
    expect(settings).toMatchObject({ commissionBps: 3000, currency: "USD", startMonth: "2025-11" });
    expect(await months()).toEqual(before);
    expect(await syncConnection(deps, actor, id)).toMatchObject({ ok: true, ingest: { inserted: 0 } });

    // November comes out: same sales, recorded with the new rate. October is as it was.
    today = NOW;
    expect(await syncConnection(deps, actor, id)).toMatchObject({ ok: true, ingest: { inserted: 1, failed: 0 } });
    expect(await months()).toEqual([...before, { id: expect.any(String), month: "month:2026-11-29", bps: 3000, commission: 4227 }]);
  });

  it("puts in-app purchases under their app once the sales summary names it", async () => {
    const b = await newBusiness("Sample Apps (fake)", "software");
    const ledger = new Ledger(app());
    const actor: Actor = { userId: b.ownerUserId, businessId: b.businessId };
    const ctx = { businessId: b.businessId, currency: "USD", timeZone: "America/Chicago" };
    const apple = createAppleAdapter({ fetch: fakeApi({ summary: true }).fetch, now: () => NOW });
    const upload = await ledger.createConnection(actor, apple.key, apple.displayName, { commissionBps: 1500 });
    const apps = async () => (await ledger.tx(actor, (db) => listApps(db, b.businessId))).filter((a) => !a.archived);
    const month = async (period: [string, string], depositOn: string, summary: boolean) => {
      const files = [{ name: "m.txt", text: shift(fixture("report_US.txt"), NOV, period) }, ...(summary ? [{ name: "summary.txt", text: SUMMARY }] : [])];
      const res = await ledger.ingest(actor, apple, upload, await apple.parseFiles!(files, { ...upload, settings: { commissionBps: 1500, depositOn } }, ctx));
      expect(res.failed).toEqual([]);
    };

    // Without the summary each product is its own app.
    await month(["09/01/2026", "09/30/2026"], "2026-11-01", false);
    expect((await apps()).map((a) => a.name).sort()).toEqual(["Sample Notes (fake)", "Sample Notes Plus (fake)", "Sample Notes Pro (fake)"]);
    // The owner renamed one: it is theirs now and stays put.
    const plus = (await apps()).find((a) => a.name.includes("Plus"))!;
    await ledger.tx(actor, (db) => renameApp(db, b.businessId, plus.id, "Plus plan (fake)"));

    await month(OCT, "2026-12-01", true);
    const after = await apps();
    expect(after.map((a) => a.name).sort()).toEqual(["Plus plan (fake)", "Sample Notes (fake)"]);
    expect(after.find((a) => a.name === "Sample Notes (fake)")!.products.map((p) => p.productKey).sort()).toEqual(["SAMPLEAPP1", "SAMPLEPRO"]);
    // A product the owner moved out isn't pulled back by later months.
    const notes = after.find((a) => a.name === "Sample Notes (fake)")!;
    await ledger.tx(actor, (db) => moveProduct(db, b.businessId, { source: apple.key, productKey: "SAMPLEPRO" }, plus.id));
    await month(NOV, "2027-01-02", true);
    expect((await apps()).find((a) => a.id === notes.id)!.products.map((p) => p.productKey)).toEqual(["SAMPLEAPP1"]);
  });

  it("the feed keeps the summary with each month it downloads", async () => {
    const apple = createAppleAdapter({ fetch: fakeApi({ summary: true }).fetch, now: () => NOW });
    const r = await apple.sync(conn(), null);
    const oct = apple.normalize({ ...r.events[0]!, id: randomUUID(), businessId: biz.businessId, connectionId: null, receivedAt: NOW.toISOString() }, { ...biz, connection: conn() });
    const pro = oct.find((x) => x.type === "payment" && x.externalId.endsWith(":SAMPLEPRO")) as { product?: unknown; lines: unknown[] };
    expect(pro.product).toEqual({ key: "SAMPLEPRO", title: "Sample Notes Pro (fake)", app: { key: "SAMPLEAPP1", title: "Sample Notes (fake)" } });
    // A yearly subscription says how many months it pays for.
    const plus = oct.find((x) => x.type === "payment" && x.externalId.endsWith(":SAMPLESUB")) as { lines: { termMonths?: number }[] };
    expect(plus.lines[0]!.termMonths).toBe(12);
    expect((pro as { lines: { termMonths?: number }[] }).lines[0]!.termMonths).toBeUndefined();
    expect(WaitingMonth.parse(r.events[1]!.payload).files.map((f) => f.name)).toEqual(["2026-11 all regions.txt", "2026-11 sales summary.txt"]);
  });
});
