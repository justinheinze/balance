// End to end for Phase 2, against Postgres with row-level security: connect
// both feeds (fake APIs), sync, reconcile the deposit to the bank line, work
// the review inbox, and apply a rule on the next sync. Lives under
// src/adapters/ because it wires the real adapters to fake APIs.

import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import type { Adapter } from "@/core/adapter";
import { createRule, expenseFromBankLine, paymentFromBankLine } from "@/core/bank-actions";
import { checkState, disconnect, finishConnect, startConnect, syncConnection, type SecretKey } from "@/core/connections";
import { dismiss, loadInbox } from "@/core/inbox";
import { Ledger, manualConnection, type Actor } from "@/core/ledger";
import { matchBankLine } from "@/core/reconcile";
import { app, closePools, hasDb, newBusiness, owner } from "../../tests/helpers/db";
import { manualAdapter } from "./manual";
import { createPlaidAdapter } from "./plaid";
import { FAKE_ENV as PLAID_ENV, fakePlaidApi } from "./plaid/fixtures/fake-api";
import { createSquareAdapter } from "./square";
import { FAKE_ENV as SQUARE_ENV, fakeSquareApi } from "./square/fixtures/fake-api";

const NOW = () => new Date("2026-11-07T12:00:00Z");

describe.skipIf(!hasDb)("automatic feeds, end to end", () => {
  afterAll(closePools);

  async function setup() {
    const biz = await newBusiness();
    const ledger = new Ledger(app());
    const actor: Actor = { userId: biz.ownerUserId, businessId: biz.businessId };
    const keys: SecretKey[] = [{ id: "test", key: randomBytes(32) }];
    const merchantId = `MFAKE-${randomUUID()}`;
    const squareApi = fakeSquareApi({ merchantId });
    const adapters: Record<string, Adapter> = {
      square: createSquareAdapter({ fetch: squareApi.fetch, env: SQUARE_ENV, now: NOW }),
      plaid: createPlaidAdapter({ fetch: fakePlaidApi({ itemId: `item-${randomUUID()}` }).fetch, env: PLAID_ENV, now: NOW }),
      manual: manualAdapter,
    };
    const deps = { ledger, keys, adapterFor: (k: string) => adapters[k]!, entry: { adapter: manualAdapter, connection: manualConnection(biz.businessId) } };
    const ctx = { businessId: biz.businessId, currency: "USD", timeZone: "America/Chicago" };

    async function connect(key: string, params: Record<string, string>) {
      const started = await ledger.tx(actor, (db) =>
        startConnect(db, keys, adapters[key]!, ctx, { callbackUrl: `https://app.example.test/api/connect/${key}/callback` }));
      const state = new URL(started.redirectUrl).searchParams.get("state") ?? `${started.connectionId}.unused`;
      await ledger.tx(actor, async (db) => {
        // Plaid's hosted page puts state on our callback, not its own URL; read it back from the link token request instead.
        const id = key === "plaid" ? started.connectionId : await checkState(db, biz.businessId, state);
        await finishConnect(db, keys, adapters[key]!, ctx, id, params);
      });
      return started.connectionId;
    }
    const category = async (name: string) =>
      (await owner().query("SELECT id FROM categories WHERE business_id = $1 AND name = $2", [biz.businessId, name])).rows[0]?.id as string;
    const anyExpenseCategory = async () =>
      (await owner().query("SELECT id FROM categories WHERE business_id = $1 AND type = 'expense' ORDER BY sort_order LIMIT 1", [biz.businessId])).rows[0].id as string;
    return { biz, ledger, actor, keys, deps, connect, category, anyExpenseCategory, squareApi, merchantId };
  }

  it("connects, keeps credentials encrypted, syncs, and suggests the deposit match", async () => {
    const { biz, ledger, actor, deps, connect } = await setup();
    const sq = await connect("square", { code: "sandbox-fake-code" });
    const bank = await connect("plaid", {});

    // Stored encrypted: no token text anywhere in the row.
    const secret = await owner().query("SELECT ciphertext FROM connection_secrets WHERE connection_id = $1", [sq]);
    expect(secret.rows[0].ciphertext.toString("latin1")).not.toContain("FAKEACCESSTOKEN");
    const conn = await owner().query("SELECT status, external_account_ref, settings FROM connections WHERE id = $1", [bank]);
    expect(conn.rows[0]).toMatchObject({ status: "active", external_account_ref: expect.stringMatching(/^item-/) });
    expect(Object.keys(conn.rows[0].settings.accountMap)).toHaveLength(2);
    expect(JSON.stringify(conn.rows[0].settings)).not.toMatch(/access-sandbox|link-sandbox/);

    const s1 = await syncConnection(deps, actor, sq);
    expect(s1).toMatchObject({ ok: true, ingest: { failed: 0 } });
    const s2 = await syncConnection(deps, actor, bank);
    expect(s2).toMatchObject({ ok: true, ingest: { inserted: 6, failed: 0 } });
    // Running again adds nothing.
    expect(await syncConnection(deps, actor, sq)).toMatchObject({ ok: true, ingest: { inserted: 0 } });

    const inbox = await ledger.tx(actor, (db) => loadInbox(db, biz.businessId, { bank: true, deposits: true }));
    const match = inbox.items.find((i) => i.kind === "match_suggestion");
    expect(match).toMatchObject({ amountMinor: 35754, target: { type: "deposit", label: expect.stringContaining("po_1") } });
    expect(inbox.items.filter((i) => i.kind === "deposit_off")).toEqual([]); // both deposits add up exactly
    expect(inbox.items.some((i) => i.kind === "source_flag" && /partial refund/i.test(i.detail))).toBe(true);
    expect(inbox.items.filter((i) => i.kind === "money_out")).toHaveLength(4); // linen, oils, rent, coffee (posted)
    expect(inbox.items.filter((i) => i.kind === "money_in")).toHaveLength(1); // the person-to-person transfer

    if (match?.kind === "match_suggestion") {
      expect(await ledger.tx(actor, (db) => matchBankLine(db, biz.businessId, match.id, match.target))).toBe(true);
    }
    const after = await ledger.tx(actor, (db) => loadInbox(db, biz.businessId, { bank: true, deposits: true }));
    expect(after.items.some((i) => i.kind === "match_suggestion")).toBe(false);
  });

  it("turns bank lines into an expense and a client payment, once each, and remembers a rule", async () => {
    const { biz, ledger, actor, deps, connect, anyExpenseCategory } = await setup();
    const bank = await connect("plaid", {});
    await syncConnection(deps, actor, bank);
    const inbox = await ledger.tx(actor, (db) => loadInbox(db, biz.businessId, { bank: true, deposits: false }));
    const linen = inbox.items.find((i) => i.kind === "money_out" && i.detail.includes("FRESH LINEN"));
    const transfer = inbox.items.find((i) => i.kind === "money_in" && i.detail.includes("ZELLE"));
    expect(linen && transfer).toBeTruthy();
    const cat = await anyExpenseCategory();

    const expenseId = await ledger.tx(actor, (db) => expenseFromBankLine(db, deps, actor, linen!.id, { categoryId: cat }));
    await expect(ledger.tx(actor, (db) => expenseFromBankLine(db, deps, actor, linen!.id, { categoryId: cat }))).rejects.toThrow(/already matched/);
    const e = await owner().query(
      `SELECT e.amount_minor::int AS amount, p.display_name, e.payment_account_id IS NOT NULL AS has_account,
              (SELECT category_id FROM expense_lines WHERE expense_id = e.id) AS cat
         FROM expenses e JOIN parties p ON p.id = e.vendor_party_id WHERE e.id = $1`, [expenseId]);
    expect(e.rows[0]).toEqual({ amount: 8400, display_name: "Fresh Linen", has_account: true, cat });

    const paymentId = await ledger.tx(actor, (db) => paymentFromBankLine(db, deps, actor, transfer!.id));
    const p = await owner().query(
      "SELECT p.gross_minor::int AS gross, t.tender FROM payments p JOIN payment_tenders t ON t.payment_id = p.id WHERE p.id = $1", [paymentId]);
    expect(p.rows[0]).toEqual({ gross: 15000, tender: "transfer" });

    // A rule from this choice, set to apply on its own, handles the next linen charge.
    const vendor = (await owner().query("SELECT vendor_party_id FROM expenses WHERE id = $1", [expenseId])).rows[0].vendor_party_id;
    await ledger.tx(actor, (db) => createRule(db, biz.businessId, { phrase: "fresh linen", categoryId: cat, vendorPartyId: vendor, autoApply: true }));
    const acct = (await owner().query("SELECT account_id FROM bank_transactions WHERE id = $1", [linen!.id])).rows[0].account_id;
    // A second linen charge arrives (entered as a CSV-style bank line through the owner role for brevity).
    await owner().query(
      `WITH r AS (INSERT INTO raw_events (business_id, source, external_id, payload) VALUES ($1, 'test', 'linen-2', '{}') RETURNING id)
       INSERT INTO bank_transactions (business_id, account_id, posted_on, currency, amount_minor, description, source, external_id, raw_event_id)
       SELECT $1, $2, '2026-11-12', 'USD', -8400, 'FRESH LINEN CO', 'test', 'linen-2', id FROM r`,
      [biz.businessId, acct],
    );
    const s = await syncConnection(deps, actor, bank);
    expect(s).toMatchObject({ ok: true, autoApplied: 1 });
    const left = await ledger.tx(actor, (db) => loadInbox(db, biz.businessId, { bank: true, deposits: false }));
    expect(left.items.filter((i) => i.kind === "money_out" && i.detail.includes("FRESH LINEN"))).toEqual([]);
  });

  it("set-aside items leave the inbox", async () => {
    const { biz, ledger, actor, deps, connect } = await setup();
    const bank = await connect("plaid", {});
    await syncConnection(deps, actor, bank);
    const before = await ledger.tx(actor, (db) => loadInbox(db, biz.businessId, { bank: true, deposits: false }));
    const rent = before.items.find((i) => i.kind === "money_out" && i.detail.includes("RENT"))!;
    await ledger.tx(actor, (db) => dismiss(db, biz.businessId, "money_out", rent.id, "owner_draw"));
    const after = await ledger.tx(actor, (db) => loadInbox(db, biz.businessId, { bank: true, deposits: false }));
    expect(after.items.find((i) => i.id === rent.id)).toBeUndefined();
  });

  it("marks a connection for reconnecting when the source rejects it, and disconnecting deletes the credentials", async () => {
    const { biz, ledger, actor, keys, deps, connect } = await setup();
    const sq = await connect("square", { code: "sandbox-fake-code" });
    const broken = { ...deps, adapterFor: () => createSquareAdapter({ fetch: fakeSquareApi({ unauthorized: true }).fetch, env: SQUARE_ENV, now: NOW }) };
    expect(await syncConnection(broken, actor, sq)).toMatchObject({ ok: false, needsReauth: true });
    const inbox = await ledger.tx(actor, (db) => loadInbox(db, biz.businessId, { bank: false, deposits: true }));
    expect(inbox.items[0]).toMatchObject({ kind: "connection_problem", title: expect.stringMatching(/^Reconnect/) });

    await disconnect({ ledger, keys, adapterFor: deps.adapterFor }, actor, sq);
    expect((await owner().query("SELECT count(*)::int AS n FROM connection_secrets WHERE connection_id = $1", [sq])).rows[0].n).toBe(0);
    expect((await owner().query("SELECT status FROM connections WHERE id = $1", [sq])).rows[0].status).toBe("disconnected");
  });

  it("row-level security: staff can't read credentials, bookkeepers can't re-point them, other businesses see nothing", async () => {
    const { biz, ledger, actor, connect, merchantId } = await setup();
    const sq = await connect("square", { code: "sandbox-fake-code" });
    const addMember = async (role: string) => {
      const id = randomUUID();
      await owner().query("INSERT INTO auth.users (id, email) VALUES ($1, $2)", [id, `${role}-${id}@example.test`]);
      await owner().query("INSERT INTO memberships (business_id, user_id, role) VALUES ($1, $2, $3)", [biz.businessId, id, role]);
      return { userId: id, businessId: biz.businessId };
    };
    const staff = await addMember("staff");
    const bookkeeper = await addMember("bookkeeper");
    expect(await ledger.tx(staff, async (db) => (await db.query("SELECT count(*)::int AS n FROM connection_secrets")).rows[0].n)).toBe(0);
    await expect(ledger.tx(bookkeeper, (db) => db.query("UPDATE connections SET credentials_ref = 'x' WHERE id = $1", [sq]))).rejects.toThrow(/owner/);
    await expect(ledger.tx(bookkeeper, (db) => db.query("DELETE FROM connection_secrets WHERE connection_id = $1", [sq]))).resolves.toMatchObject({ rowCount: 0 });
    const other = await newBusiness("Other (fake)");
    const outsider = { userId: other.ownerUserId, businessId: biz.businessId };
    expect(await ledger.tx(outsider, async (db) => (await db.query("SELECT count(*)::int AS n FROM connection_secrets")).rows[0].n)).toBe(0);
    // A webhook can find the connection without a signed-in user, but learns only ids.
    const found = await app().query("SELECT * FROM app.connection_for_webhook('square', $1)", [merchantId]);
    expect(found.rows).toEqual([{ connection_id: sq, business_id: biz.businessId, connected_by: actor.userId }]);
  });
});
