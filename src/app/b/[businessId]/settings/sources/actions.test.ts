// Changing a connected store's commission rate on Money sources: who may, on
// which connections, and to what. Runs the page's own action. Fake data only.
import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { getAdapter, listAdapters } from "@/adapters/registry";
import { Ledger } from "@/core/ledger";
import { addMember, type Member } from "@/core/members";
import { usesCommissionRate } from "@/core/sources";
import { app, closePools, hasDb, newBusiness, owner, type TestBusiness } from "../../../../../../tests/helpers/db";

let signedIn = "";
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: vi.fn(), headers: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: (url: string) => { throw new Error(`to ${decodeURIComponent(url)}`); } }));
vi.mock("@/lib/feeds", () => ({}));
vi.mock("@/lib/db", () => ({ ledger: { tx: (...a: Parameters<Ledger["tx"]>) => new Ledger(app()).tx(...a) } }));
// The signed-in person's real role in the business, from the database.
vi.mock("@/lib/session", () => ({
  requireMembership: async (businessId: string) => {
    const actor = { userId: signedIn, businessId };
    const mine = await new Ledger(app()).tx(actor, async (db) => (await db.query("SELECT business_id, role FROM app.my_businesses()")).rows);
    const m = mine.find((r) => r.business_id === businessId);
    if (!m) throw new Error("not a member");
    return { businessId, role: m.role, actor };
  },
}));
import { changeCommissionRate } from "./actions";

const store = listAdapters().find((a) => usesCommissionRate(a) && a.setup?.keyFields)!;
const processor = listAdapters().find((a) => a.setup?.kind === "card_processor")!;

describe.skipIf(!hasDb)("changing a connected store's commission rate", () => {
  afterAll(closePools);
  beforeEach(() => { signedIn = ""; });

  /** A connection as it stands once connected; without keys it was only used for uploads. */
  async function connection(b: TestBusiness, adapterKey: string, withKeys = true) {
    const ledger = new Ledger(app());
    const actor = { userId: b.ownerUserId, businessId: b.businessId };
    const { id } = await ledger.createConnection(actor, adapterKey, getAdapter(adapterKey).displayName, { commissionBps: 1500, currency: "USD" });
    if (withKeys)
      await ledger.tx(actor, async (db) => {
        const secret = (await db.query(
          "INSERT INTO connection_secrets (business_id, connection_id, key_id, ciphertext) VALUES ($1, $2, 'test', $3) RETURNING id", [b.businessId, id, randomBytes(40)],
        )).rows[0].id;
        await db.query("UPDATE connections SET credentials_ref = $2 WHERE id = $1", [id, secret]);
      });
    return id!;
  }
  const settingsOf = async (id: string) => (await owner().query("SELECT settings FROM connections WHERE id = $1", [id])).rows[0].settings;
  const change = (businessId: string, id: string, rate?: string) => {
    const form = new FormData();
    if (rate !== undefined) form.set("commissionBps", rate);
    return changeCommissionRate(businessId, id, form);
  };

  it("an owner changes it, and the connection keeps its other settings", async () => {
    const b = await newBusiness("Sample Apps (fake)", "software");
    const id = await connection(b, store.key);
    signedIn = b.ownerUserId;
    await expect(change(b.businessId, id, "3000")).rejects.toThrow(/^to .*[?]rate=1$/);
    expect(await settingsOf(id)).toEqual({ commissionBps: 3000, currency: "USD" });
  });

  it.each<Member["role"]>(["bookkeeper", "staff", "accountant"])("a %s can't", async (role) => {
    const b = await newBusiness("Sample Apps (fake)", "software");
    const id = await connection(b, store.key);
    const email = `person-${randomUUID()}@example.test`;
    await new Ledger(app()).tx({ userId: b.ownerUserId, businessId: b.businessId }, (db) => addMember(db, b.businessId, email, role));
    signedIn = (await owner().query("SELECT id FROM auth.users WHERE email = $1", [email])).rows[0].id;
    expect(await change(b.businessId, id, "3000")).toBeUndefined();
    expect(await settingsOf(id)).toMatchObject({ commissionBps: 1500 });
  });

  it("refuses another business's connection, even one the same person owns", async () => {
    const mine = await newBusiness("Sample Apps (fake)", "software");
    const theirs = await newBusiness("Other Apps (fake)", "software");
    const id = await connection(theirs, store.key);
    signedIn = mine.ownerUserId;
    await expect(change(mine.businessId, id, "3000")).rejects.toThrow(/Connection not found/);
    await owner().query("INSERT INTO memberships (business_id, user_id, role) VALUES ($1, $2, 'owner')", [theirs.businessId, mine.ownerUserId]);
    await expect(change(mine.businessId, id, "3000")).rejects.toThrow(/Connection not found/);
    expect(await settingsOf(id)).toMatchObject({ commissionBps: 1500 });
  });

  it("refuses a rate that isn't one of the choices", async () => {
    const b = await newBusiness("Sample Apps (fake)", "software");
    const id = await connection(b, store.key);
    signedIn = b.ownerUserId;
    for (const rate of [undefined, "", "0", "2000", "9999", "-1500", "1500.5", "abc"])
      await expect(change(b.businessId, id, rate)).rejects.toThrow(/Choose one of the commission rates/);
    expect(await settingsOf(id)).toMatchObject({ commissionBps: 1500 });
  });

  it("refuses a source without a rate, and a store that isn't connected", async () => {
    const b = await newBusiness("Sample Apps (fake)", "software");
    signedIn = b.ownerUserId;
    await expect(change(b.businessId, await connection(b, processor.key), "3000")).rejects.toThrow(/doesn't use a commission rate/);
    await expect(change(b.businessId, await connection(b, store.key, false), "3000")).rejects.toThrow(/Connection not found/);
  });
});
