import { afterAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { Ledger, beginAs } from "@/core/ledger";
import { app, closePools, hasDb, newBusiness, owner, type TestBusiness } from "../../tests/helpers/db";
import { setLock } from "./books-lock";
import { seedDemoBusiness } from "./demo";
import { postJournalEntry } from "./journal";
import { addMember } from "./members";

const NOW = new Date("2026-11-27T21:30:00Z");

/** One statement as a person, the way the app deletes: its own transaction, no billing gate. */
async function asPerson(userId: string, businessId: string | undefined, sql: string, values: unknown[] = []) {
  const db = await app().connect();
  try {
    await db.query(beginAs(userId, businessId));
    const rows = (await db.query(sql, values)).rows;
    await db.query("COMMIT");
    return rows;
  } catch (e) {
    await db.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    db.release();
  }
}

/** How many rows in any table still name the business. */
async function rowsNaming(businessId: string): Promise<Record<string, number>> {
  const tables = (await owner().query(
    `SELECT c.oid::regclass::text AS t FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'business_id' AND NOT a.attisdropped
      WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')`)).rows.map((r) => r.t as string);
  const left: Record<string, number> = {};
  for (const t of tables) {
    const n = (await owner().query(`SELECT count(*)::int AS n FROM ${t} WHERE business_id = $1`, [businessId])).rows[0].n as number;
    if (n > 0) left[t] = n;
  }
  const self = (await owner().query("SELECT count(*)::int AS n FROM businesses WHERE id = $1", [businessId])).rows[0].n as number;
  if (self > 0) left.businesses = self;
  return left;
}

describe.skipIf(!hasDb)("leaving", () => {
  afterAll(closePools);
  const ledger = () => new Ledger(app());
  const actorOf = (biz: TestBusiness) => ({ userId: biz.ownerUserId, businessId: biz.businessId });
  const addPerson = async (biz: TestBusiness, role: "owner" | "bookkeeper" | "accountant" | "staff") => {
    const email = `${role}-${randomUUID()}@example.test`;
    await ledger().tx(actorOf(biz), (db) => addMember(db, biz.businessId, email, role));
    return { email, userId: (await owner().query("SELECT id FROM auth.users WHERE email = $1", [email])).rows[0].id as string };
  };
  const del = (userId: string, businessId: string, name: string) => asPerson(userId, businessId, "SELECT app.delete_business($1, $2)", [businessId, name]);

  it("deletes a business with a year of books, locked periods, billing and all, and nothing else", async () => {
    const biz = await newBusiness("Going Away (fake)");
    const keep = await newBusiness("Staying Put (fake)");
    const actor = actorOf(biz);
    await owner().query(
      `UPDATE business_profiles SET sells_retail = true, collects_sales_tax = true, sells_gift_cards = true, sells_packages = true,
         practitioner_arrangement = 'mixed', payment_channels = '{card_processor,cash,transfer}', bank_feed_mode = 'automatic', onboarding_completed_at = now()
        WHERE business_id = $1`, [biz.businessId]);
    await ledger().tx(actor, async (db) => {
      await db.query("SELECT app.mark_demo_business($1)", [biz.businessId]);
      await seedDemoBusiness(db, actor, { now: NOW });
    });
    const entry = { entryOn: "2026-11-02", memo: "Cash put in", lines: [{ account: "s:cash", debitMinor: 500, creditMinor: 0 }, { account: "s:owner", debitMinor: 0, creditMinor: 500 }] };
    await ledger().tx(actor, (db) => postJournalEntry(db, biz.businessId, entry));
    await ledger().tx(actorOf(keep), (db) => postJournalEntry(db, keep.businessId, entry));
    await ledger().tx(actor, (db) => setLock(db, biz.businessId, "2026-06-30"));
    await addPerson(biz, "bookkeeper");
    // On a copy that charges it also has a trial, a subscription and counts.
    await app().query("SELECT app.billing_record($1, $2, $3, 'active', now() + interval '20 days', false, 30)", [biz.businessId, "cus_" + biz.businessId, "sub_" + biz.businessId]);
    await app().query("SELECT app.usage_take($1, 'receipt_reads', 10)", [biz.businessId]);
    const before = await rowsNaming(biz.businessId);
    expect(Object.keys(before).length).toBeGreaterThan(20);
    const keptBefore = await rowsNaming(keep.businessId);

    await del(biz.ownerUserId, biz.businessId, "  going away (FAKE) ");
    expect(await rowsNaming(biz.businessId)).toEqual({});
    expect(await rowsNaming(keep.businessId)).toEqual(keptBefore);
    // The people are still there: an account outlives a business.
    expect((await owner().query("SELECT count(*)::int AS n FROM auth.users WHERE id = $1", [biz.ownerUserId])).rows[0].n).toBe(1);
  }, 120_000); // builds a full sample year, like the tests in src/core/demo

  it("refuses the wrong name, anyone but an owner, and an owner of some other business", async () => {
    const biz = await newBusiness("Hard To Delete (fake)");
    const other = await newBusiness("Nosy Neighbour (fake)");
    const bookkeeper = await addPerson(biz, "bookkeeper");
    const accountant = await addPerson(biz, "accountant");
    await expect(del(biz.ownerUserId, biz.businessId, "Hard To Delete")).rejects.toThrow(/Type the name/);
    await expect(del(biz.ownerUserId, biz.businessId, "")).rejects.toThrow(/Type the name/);
    await expect(del(bookkeeper.userId, biz.businessId, "Hard To Delete (fake)")).rejects.toThrow(/Only an owner/);
    await expect(del(accountant.userId, biz.businessId, "Hard To Delete (fake)")).rejects.toThrow(/Only an owner/);
    await expect(del(other.ownerUserId, biz.businessId, "Hard To Delete (fake)")).rejects.toThrow(/Only an owner/);
    // Selecting their own business and naming this one gets nowhere either.
    await expect(asPerson(other.ownerUserId, other.businessId, "SELECT app.delete_business($1, $2)", [biz.businessId, "Hard To Delete (fake)"])).rejects.toThrow(/Only an owner/);
    expect((await rowsNaming(biz.businessId)).businesses).toBe(1);
    // Nothing else lets the app delete a business or its records.
    await expect(asPerson(biz.ownerUserId, biz.businessId, "DELETE FROM businesses WHERE id = $1", [biz.businessId])).rejects.toThrow();
    await expect(asPerson(biz.ownerUserId, biz.businessId, "SELECT set_config('app.purging_business', $1, true)", [biz.businessId])
      .then(() => asPerson(biz.ownerUserId, biz.businessId, "DELETE FROM memberships WHERE business_id = $1", [biz.businessId]))).rejects.toThrow();
  });

  it("won't delete an account that is a business's only owner", async () => {
    const biz = await newBusiness("Only Mine (fake)");
    expect(await asPerson(biz.ownerUserId, undefined, "SELECT business_id, name FROM app.only_owner_of()")).toEqual([{ business_id: biz.businessId, name: "Only Mine (fake)" }]);
    await expect(asPerson(biz.ownerUserId, undefined, "SELECT app.delete_account()")).rejects.toThrow(/only you own/);
    expect((await owner().query("SELECT deleted_at FROM auth.users WHERE id = $1", [biz.ownerUserId])).rows[0].deleted_at).toBeNull();
    // With a second owner, the first may go.
    const second = await addPerson(biz, "owner");
    expect(await asPerson(biz.ownerUserId, undefined, "SELECT business_id FROM app.only_owner_of()")).toEqual([]);
    const left = await asPerson(biz.ownerUserId, undefined, "SELECT app.delete_account() AS b");
    expect(left.map((r) => r.b)).toEqual([biz.businessId]);
    // And now the second is the only owner.
    expect(await asPerson(second.userId, undefined, "SELECT business_id FROM app.only_owner_of()")).toEqual([{ business_id: biz.businessId }]);
  });

  it("takes a person's name, email and ways in off the record, and leaves what they entered", async () => {
    const biz = await newBusiness("Carries On (fake)");
    const person = await addPerson(biz, "bookkeeper");
    const actor = { userId: person.userId, businessId: biz.businessId };
    const entryId = await ledger().tx(actor, (db) => postJournalEntry(db, biz.businessId, {
      entryOn: "2026-11-02", memo: "Entered before leaving", lines: [{ account: "s:cash", debitMinor: 700, creditMinor: 0 }, { account: "s:owner", debitMinor: 0, creditMinor: 700 }],
    }));
    await owner().query("UPDATE auth.users SET name = 'Pat Example' WHERE id = $1", [person.userId]);
    await owner().query("INSERT INTO auth.passkeys (id, user_id, public_key, name) VALUES ($1, $2, '\\x00', 'Laptop')", [randomUUID(), person.userId]);
    await owner().query("INSERT INTO auth.accounts (provider, provider_account_id, user_id) VALUES ('google', $1, $2)", [randomUUID(), person.userId]);
    await owner().query("INSERT INTO auth.verification_tokens (identifier, token, expires) VALUES ($1, $2, now() + interval '1 day')", [person.email, randomUUID()]);
    const before = (await owner().query("SELECT session_version FROM auth.users WHERE id = $1", [person.userId])).rows[0].session_version as number;

    const left = await asPerson(person.userId, undefined, "SELECT app.delete_account() AS b");
    expect(left.map((r) => r.b)).toEqual([biz.businessId]);

    const user = (await owner().query("SELECT email::text, name, email_verified, session_version, deleted_at FROM auth.users WHERE id = $1", [person.userId])).rows[0];
    expect(user.email).toBe(`deleted-${person.userId}@deleted.invalid`);
    expect(user).toMatchObject({ name: "Deleted account", email_verified: null, session_version: before + 1 });
    expect(user.deleted_at).toBeInstanceOf(Date);
    for (const [table, column, value] of [["auth.passkeys", "user_id", person.userId], ["auth.accounts", "user_id", person.userId], ["auth.verification_tokens", "identifier", person.email]] as const) {
      expect((await owner().query(`SELECT count(*)::int AS n FROM ${table} WHERE ${column}::text = $1`, [value])).rows[0].n).toBe(0);
    }
    expect((await owner().query("SELECT revoked_at IS NOT NULL AS out FROM memberships WHERE business_id = $1 AND user_id = $2", [biz.businessId, person.userId])).rows[0].out).toBe(true);
    // They can no longer read the business; what they entered is still in its books.
    expect(await asPerson(person.userId, biz.businessId, "SELECT id FROM journal_entries WHERE business_id = $1", [biz.businessId])).toEqual([]);
    expect(await asPerson(biz.ownerUserId, biz.businessId, "SELECT created_by FROM journal_entries WHERE id = $1", [entryId])).toEqual([{ created_by: person.userId }]);
    // Their old address is free for a new account, and asking twice does nothing.
    await owner().query("INSERT INTO auth.users (email) VALUES ($1)", [person.email]);
    expect(await asPerson(person.userId, undefined, "SELECT app.delete_account() AS b")).toEqual([]);
    // One person can't delete another: the function only ever acts on whoever is signed in.
    expect((await owner().query("SELECT deleted_at FROM auth.users WHERE id = $1", [biz.ownerUserId])).rows[0].deleted_at).toBeNull();
  });
});
