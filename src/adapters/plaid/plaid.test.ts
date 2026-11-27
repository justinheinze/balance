// Bank feed adapter tests, written before the adapter. Shared contract
// (snapshot, no duplicates on replay) plus feed-specific behaviour, against
// sandbox-shaped responses from a fake API. Fake data only.

import { createHash, generateKeyPairSync, sign } from "node:crypto";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { NeedsReauthError, type Connection } from "@/core/adapter";
import { CanonicalRecord } from "@/core/canonical";
import { runAdapterContract, type FixtureEnv } from "../../../tests/adapter-contract";
import { CARD, CHECKING, FAKE_CREDENTIALS, FAKE_ENV, fakePlaidApi } from "./fixtures/fake-api";
import { createPlaidAdapter } from "./index";

const NOW = new Date("2026-11-07T12:00:00Z");
const make = (api = fakePlaidApi()) => createPlaidAdapter({ fetch: api.fetch, env: FAKE_ENV, now: () => NOW });
const adapter = make();

async function synced(env: FixtureEnv) {
  const accountMap = { [CHECKING]: await env.makeAccount("Operating checking", "0000"), [CARD]: await env.makeAccount("Business card", "3333") };
  const connection = await env.makeConnection("Bank feed", { accountMap });
  const { events } = await adapter.sync({ ...connection, credentials: FAKE_CREDENTIALS }, null);
  return [{ connection, inputs: events }];
}

runAdapterContract({
  adapter,
  fixture: synced,
  snapshotFile: path.join(__dirname, "fixtures", "expected.json"),
});

const biz = { businessId: "00000000-0000-4000-8000-00000000b12e", currency: "USD", timeZone: "America/Chicago" };
const accountMap = { [CHECKING]: "00000000-0000-4000-8000-aaaa00000001", [CARD]: "00000000-0000-4000-8000-aaaa00000002" };
const conn: Connection = { id: "00000000-0000-4000-8000-cccc00000001", businessId: biz.businessId, adapterKey: "plaid", settings: { accountMap }, syncCursor: null };
const norm = (a: ReturnType<typeof make>, e: { source: string; externalId: string; payload: unknown }) =>
  a.normalize({ ...e, id: "00000000-0000-4000-8000-eeee00000001", businessId: biz.businessId, connectionId: conn.id, receivedAt: NOW.toISOString() }, { ...biz, connection: conn });

describe("bank feed details", () => {
  it("reads every page and returns the final cursor", async () => {
    const api = fakePlaidApi();
    const res = await make(api).sync({ ...conn, credentials: FAKE_CREDENTIALS }, null);
    expect(api.calls.filter((c) => c.path === "/transactions/sync").map((c) => c.body.cursor)).toEqual([undefined, "cursor-page-2"]);
    expect(res.nextCursor).toEqual({ cursor: "cursor-final" });
  });

  it("skips pending transactions and keeps the latest version of a changed one", async () => {
    const { events } = await adapter.sync({ ...conn, credentials: FAKE_CREDENTIALS }, null);
    const ids = events.map((e) => e.externalId);
    expect(ids).not.toContain("txn_05"); // pending, then removed
    expect(ids.filter((i) => i === "txn_03")).toHaveLength(1);
    const oils = norm(adapter, events.find((e) => e.externalId === "txn_03")!)[0];
    expect(oils).toMatchObject({ amountMinor: -4291 });
  });

  it("uses the ledger's sign: money in is positive, money out negative", async () => {
    const { events } = await adapter.sync({ ...conn, credentials: FAKE_CREDENTIALS }, null);
    const recs = events.flatMap((e) => norm(adapter, e));
    for (const r of recs) expect(() => CanonicalRecord.parse(r)).not.toThrow();
    expect(recs.find((r) => r.externalId === "txn_01")).toMatchObject({ amountMinor: 35754, accountId: accountMap[CHECKING], postedOn: "2026-11-04" });
    expect(recs.find((r) => r.externalId === "txn_06")).toMatchObject({ amountMinor: -180000 });
  });

  it("masks account-like numbers and stores no addresses", async () => {
    const { events } = await adapter.sync({ ...conn, credentials: FAKE_CREDENTIALS }, null);
    const all = JSON.stringify(events);
    expect(all).not.toMatch(/\d{8,}/);
    expect(all).not.toMatch(/Fake St|postal_code|store_number/);
    expect(norm(adapter, events.find((e) => e.externalId === "txn_04")!)[0]).toMatchObject({ description: expect.stringContaining("••••7890") });
  });

  it("refuses a transaction for an account the business hasn't linked, so it shows in the inbox", () => {
    const e = { source: "plaid", externalId: "txn_x", payload: { transaction_id: "txn_x", account_id: "acc_OTHER", amount: 5, date: "2026-11-01", iso_currency_code: "USD", name: "X" } };
    expect(() => norm(adapter, e)).toThrow(/account/i);
  });

  it("asks for reconnecting when the bank needs the owner to sign in again", async () => {
    await expect(make(fakePlaidApi({ loginRequired: true })).sync({ ...conn, credentials: FAKE_CREDENTIALS }, null)).rejects.toBeInstanceOf(NeedsReauthError);
  });

  it("connects through a hosted sign-in page and creates only bank and card accounts", async () => {
    const api = fakePlaidApi();
    const a = make(api);
    const started = await a.connect(biz, { redirectUri: "https://app.example.test/api/connect/plaid/callback", state: "c1.nonce", webhookUrl: "https://app.example.test/api/webhooks/plaid" });
    expect(started.redirectUrl).toBe("https://secure.plaid.com/hl/FAKEHOSTEDLINK");
    const create = api.calls.find((c) => c.path === "/link/token/create")!.body as any;
    expect(create.hosted_link.completion_redirect_uri).toContain("state=c1.nonce");
    expect(create.webhook).toBe("https://app.example.test/api/webhooks/plaid");
    expect(create.user.client_user_id).toBe(biz.businessId);
    const done = await a.finishConnect!({}, started.pending, biz);
    expect(done.externalAccountRef).toBe("item_FAKEITEM01");
    expect(done.displayName).toContain("First Platypus Bank");
    expect(done.accounts).toEqual([
      { externalId: CHECKING, nickname: "Plaid Checking", type: "checking", lastFour: "0000" },
      { externalId: CARD, nickname: "Plaid Credit Card", type: "credit_card", lastFour: "3333" },
    ]);
  });

  it("verifies webhook signatures before asking for a sync", async () => {
    const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const jwk = { ...(publicKey.export({ format: "jwk" }) as JsonWebKey), kid: "fake-kid", alg: "ES256" };
    const a = make(fakePlaidApi({ verificationKey: jwk }));
    const rawBody = JSON.stringify({ webhook_type: "TRANSACTIONS", webhook_code: "SYNC_UPDATES_AVAILABLE", item_id: "item_FAKEITEM01" });
    const b64 = (x: object | Buffer) => Buffer.from(x instanceof Buffer ? x : JSON.stringify(x)).toString("base64url");
    const header = b64({ alg: "ES256", kid: "fake-kid", typ: "JWT" });
    const payload = b64({ iat: Math.floor(NOW.getTime() / 1000), request_body_sha256: createHash("sha256").update(rawBody).digest("hex") });
    const sig = sign("sha256", Buffer.from(`${header}.${payload}`), { key: privateKey, dsaEncoding: "ieee-p1363" });
    const jwt = `${header}.${payload}.${b64(sig)}`;
    const ok = await a.handleSourceWebhook!({ headers: { "plaid-verification": jwt }, body: JSON.parse(rawBody), rawBody });
    expect(ok).toEqual({ externalAccountRef: "item_FAKEITEM01", events: [], syncNow: true });
    // A changed body no longer matches the signed hash.
    await expect(a.handleSourceWebhook!({ headers: { "plaid-verification": jwt }, body: {}, rawBody: rawBody + " " })).rejects.toThrow(/signature/i);
    await expect(a.handleSourceWebhook!({ headers: {}, body: {}, rawBody })).rejects.toThrow(/signature/i);
  });
});
