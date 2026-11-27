import { afterAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { Ledger } from "./ledger";
import { addMember, changeRole, listMembers, MemberError, removeMember } from "./members";
import { app, closePools, hasDb, newBusiness, owner } from "../../tests/helpers/db";

describe.skipIf(!hasDb)("members", () => {
  afterAll(closePools);

  async function setup() {
    const biz = await newBusiness();
    const ledger = new Ledger(app());
    const as = (userId: string) => ({ userId, businessId: biz.businessId });
    const email = () => `person-${randomUUID()}@example.test`;
    const idOf = async (e: string) => (await owner().query("SELECT id FROM auth.users WHERE email = $1", [e])).rows[0].id as string;
    const businessesOf = async (userId: string) => {
      const c = await app().connect();
      try {
        await c.query("BEGIN");
        await c.query("SELECT set_config('app.user_id', $1, true)", [userId]);
        const { rows } = await c.query("SELECT business_id, role FROM app.my_businesses()");
        await c.query("COMMIT");
        return rows;
      } finally {
        c.release();
      }
    };
    return { biz, ledger, me: as(biz.ownerUserId), as, email, idOf, businessesOf };
  }

  it("an owner adds someone by email, and that person can then get in with their role", async () => {
    const { biz, ledger, me, email, idOf, businessesOf } = await setup();
    const e = email();
    await ledger.tx(me, (db) => addMember(db, biz.businessId, `  ${e.toUpperCase()} `, "bookkeeper"));
    const members = await ledger.tx(me, (db) => listMembers(db, biz.businessId));
    expect(members.map((m) => [m.email, m.role, m.hasSignedIn])).toEqual([[expect.stringContaining("owner-"), "owner", false], [e, "bookkeeper", false]]);
    expect(await businessesOf(await idOf(e))).toEqual([{ business_id: biz.businessId, role: "bookkeeper" }]);
  });

  it("refuses a bad email and someone who is already a member", async () => {
    const { biz, ledger, me, email } = await setup();
    const e = email();
    await expect(ledger.tx(me, (db) => addMember(db, biz.businessId, "not an email", "staff"))).rejects.toThrow("Enter a full email address.");
    await ledger.tx(me, (db) => addMember(db, biz.businessId, e, "staff"));
    await expect(ledger.tx(me, (db) => addMember(db, biz.businessId, e, "owner"))).rejects.toThrow(/already a member/);
  });

  it("only owners can add, change or remove members", async () => {
    const { biz, ledger, me, as, email, idOf } = await setup();
    const keeper = email();
    await ledger.tx(me, (db) => addMember(db, biz.businessId, keeper, "bookkeeper"));
    const keeperId = await idOf(keeper);
    const outsider = email();
    await expect(ledger.tx(as(keeperId), (db) => addMember(db, biz.businessId, outsider, "owner"))).rejects.toThrow(MemberError);
    // The failed attempt left nothing behind, not even a login for the outsider.
    expect((await owner().query("SELECT 1 FROM auth.users WHERE email = $1", [outsider])).rowCount).toBe(0);
    await ledger.tx(as(keeperId), (db) => changeRole(db, biz.businessId, keeperId, "owner"));
    await ledger.tx(as(keeperId), (db) => removeMember(db, biz.businessId, biz.ownerUserId));
    const roles = (await ledger.tx(me, (db) => listMembers(db, biz.businessId))).map((m) => m.role);
    expect(roles).toEqual(["owner", "bookkeeper"]);
    // A bookkeeper sees only their own membership.
    expect((await ledger.tx(as(keeperId), (db) => listMembers(db, biz.businessId))).map((m) => m.email)).toEqual([keeper]);
  });

  it("the last owner can't be removed or demoted, but one of two can", async () => {
    const { biz, ledger, me, email, idOf, businessesOf } = await setup();
    await expect(ledger.tx(me, (db) => removeMember(db, biz.businessId, biz.ownerUserId))).rejects.toThrow(/needs at least one owner/);
    await expect(ledger.tx(me, (db) => changeRole(db, biz.businessId, biz.ownerUserId, "accountant"))).rejects.toThrow(/needs at least one owner/);
    const second = email();
    await ledger.tx(me, (db) => addMember(db, biz.businessId, second, "owner"));
    await ledger.tx(me, (db) => changeRole(db, biz.businessId, biz.ownerUserId, "accountant"));
    expect(await businessesOf(biz.ownerUserId)).toEqual([{ business_id: biz.businessId, role: "accountant" }]);
    const secondId = await idOf(second);
    await expect(ledger.tx({ userId: secondId, businessId: biz.businessId }, (db) => removeMember(db, biz.businessId, secondId))).rejects.toThrow(/needs at least one owner/);
  });

  it("a removed member loses access, and can be added back", async () => {
    const { biz, ledger, me, email, idOf, businessesOf } = await setup();
    const e = email();
    await ledger.tx(me, (db) => addMember(db, biz.businessId, e, "staff"));
    const id = await idOf(e);
    await ledger.tx(me, (db) => removeMember(db, biz.businessId, id));
    expect(await businessesOf(id)).toEqual([]);
    expect((await ledger.tx(me, (db) => listMembers(db, biz.businessId))).map((m) => m.email)).not.toContain(e);
    await ledger.tx(me, (db) => addMember(db, biz.businessId, e, "accountant"));
    expect(await businessesOf(id)).toEqual([{ business_id: biz.businessId, role: "accountant" }]);
  });

  it("a membership can't be moved to another business or user", async () => {
    const { biz, ledger, me } = await setup();
    const other = await newBusiness();
    await expect(ledger.tx(me, (db) => db.query("UPDATE memberships SET business_id = $2 WHERE business_id = $1", [biz.businessId, other.businessId]))).rejects.toThrow(/permission denied/);
  });
});
