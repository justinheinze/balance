import { afterAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { Ledger, type Actor } from "@/core/ledger";
import { app, closePools, hasDb, newBusiness, owner } from "../../tests/helpers/db";
import { addPreparerNote, loadPreparerQuestions, preparerNotes, setPreparerConfirmed, withdrawPreparerNote } from "./preparer";

describe.skipIf(!hasDb)("preparer confirmations and notes", () => {
  afterAll(closePools);

  async function setup() {
    const biz = await newBusiness();
    const b = biz.businessId;
    const member = async (role: "bookkeeper" | "accountant"): Promise<Actor> => {
      const id = randomUUID();
      await owner().query("INSERT INTO auth.users (id, email) VALUES ($1, $2)", [id, `${role}-${id}@example.test`]);
      await owner().query("INSERT INTO memberships (business_id, user_id, role) VALUES ($1, $2, $3)", [b, id, role]);
      return { userId: id, businessId: b };
    };
    return { b, ledger: new Ledger(app()), ownerActor: { userId: biz.ownerUserId, businessId: b }, accountant: await member("accountant"), bookkeeper: await member("bookkeeper") };
  }

  it("lets the accountant confirm a question without editing the settings", async () => {
    const { b, ledger, accountant } = await setup();
    await ledger.tx(accountant, (db) => setPreparerConfirmed(db, b, "category_tax_lines", true));
    const after = await ledger.tx(accountant, (db) => loadPreparerQuestions(db, b));
    expect(after.confirmed.category_tax_lines).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    // Still read-only for everything else.
    await expect(ledger.tx(accountant, (db) => db.query("UPDATE business_tax_settings SET accounting_basis = 'accrual' WHERE business_id = $1 RETURNING 1", [b])))
      .resolves.toMatchObject({ rowCount: 0 });
    await ledger.tx(accountant, (db) => setPreparerConfirmed(db, b, "category_tax_lines", false));
    expect((await ledger.tx(accountant, (db) => loadPreparerQuestions(db, b))).confirmed.category_tax_lines).toBeUndefined();
  });

  it("refuses confirmations from a bookkeeper", async () => {
    const { b, ledger, bookkeeper } = await setup();
    await expect(ledger.tx(bookkeeper, (db) => setPreparerConfirmed(db, b, "category_tax_lines", true))).rejects.toThrow(/owner or accountant/);
  });

  it("keeps notes from the owner and accountant, readable by the bookkeeper, withdrawn only by their author", async () => {
    const { b, ledger, ownerActor, accountant, bookkeeper } = await setup();
    await ledger.tx(accountant, (db) => addPreparerNote(db, b, "accountant", "accounting_basis", "Cash is right for you."));
    await ledger.tx(ownerActor, (db) => addPreparerNote(db, b, "owner", "accounting_basis", "Thanks!"));
    await expect(ledger.tx(bookkeeper, (db) => addPreparerNote(db, b, "accountant", "accounting_basis", "Sneaky"))).rejects.toThrow();
    await expect(ledger.tx(accountant, (db) => addPreparerNote(db, b, "owner", "accounting_basis", "Pretending"))).rejects.toThrow();
    const seen = (await ledger.tx(bookkeeper, (db) => preparerNotes(db, b, bookkeeper.userId))).get("accounting_basis")!;
    expect(seen.map((n) => [n.authorRole, n.body, n.mine])).toEqual([["accountant", "Cash is right for you.", false], ["owner", "Thanks!", false]]);
    expect(await ledger.tx(ownerActor, (db) => withdrawPreparerNote(db, seen[0]!.id))).toBe(false);
    expect(await ledger.tx(accountant, (db) => withdrawPreparerNote(db, seen[0]!.id))).toBe(true);
    expect((await ledger.tx(ownerActor, (db) => preparerNotes(db, b, ownerActor.userId))).get("accounting_basis")!.map((n) => n.body)).toEqual(["Thanks!"]);
  });
});
