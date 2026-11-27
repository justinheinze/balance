import { afterAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { Ledger, manualConnection, type Actor } from "@/core/ledger";
import { manualAdapter } from "@/adapters/manual";
import { GiftCardDraft, PaymentLineDraft, TenderDraft } from "@/core/canonical";
import { app, closePools, hasDb, newBusiness, owner } from "../../tests/helpers/db";
import { adjustBalance, clientPackage, liabilityBalances, openPackages, redeemSessions, voidRedemption } from "./liabilities";
import { pnlReport } from "./reports/pnl";

describe("gift card and package drafts", () => {
  it("never takes a card number as a gift card reference", () => {
    expect(GiftCardDraft.safeParse({ type: "gift_card", externalId: "x", reference: "GC-104" }).success).toBe(true);
    expect(GiftCardDraft.safeParse({ type: "gift_card", externalId: "x", reference: "6011 0000 1234 5678" }).success).toBe(false);
    expect(GiftCardDraft.safeParse({ type: "gift_card", externalId: "x", reference: "60110000123" }).success).toBe(false);
  });

  it("keeps card and package details on the lines and tenders they belong to", () => {
    const pkg = { name: "5 massages", sessions: 5 };
    expect(PaymentLineDraft.safeParse({ key: "1", kind: "package_sale", amountMinor: 40000, package: pkg }).success).toBe(true);
    expect(PaymentLineDraft.safeParse({ key: "1", kind: "service", amountMinor: 40000, package: pkg }).success).toBe(false);
    expect(PaymentLineDraft.safeParse({ key: "1", kind: "service", amountMinor: 100, giftCardRef: "c" }).success).toBe(false);
    expect(TenderDraft.safeParse({ key: "1", tender: "cash", amountMinor: 100, giftCardRef: "c" }).success).toBe(false);
    expect(TenderDraft.safeParse({ key: "1", tender: "gift_card", amountMinor: 100, giftCardRef: "c" }).success).toBe(true);
  });
});

describe.skipIf(!hasDb)("gift cards and packages over the ledger", () => {
  afterAll(closePools);

  async function member(businessId: string, role: "staff" | "accountant" | "bookkeeper"): Promise<Actor> {
    const id = randomUUID();
    await owner().query("INSERT INTO auth.users (id, email) VALUES ($1, $2)", [id, `${role}-${id}@example.test`]);
    await owner().query("INSERT INTO memberships (business_id, user_id, role) VALUES ($1, $2, $3)", [businessId, id, role]);
    return { userId: id, businessId };
  }

  // November 2026: a 3-session package for 100.00 (sessions worth 33.33, 33.33, 33.34),
  // a 60.00 gift card GC-1 of which 25.00 is spent, and a 20.00 card sold without a code.
  async function seeded(tracking: "total" | "per_card" = "per_card") {
    const biz = await newBusiness();
    await owner().query("UPDATE business_tax_settings SET gift_card_tracking = $2 WHERE business_id = $1", [biz.businessId, tracking]);
    const actor = { userId: biz.ownerUserId, businessId: biz.businessId };
    const ledger = new Ledger(app());
    const sale = randomUUID(), card = randomUUID();
    const bodies: Record<string, unknown>[] = [
      {
        entryType: "payment", entryId: sale, occurredAt: "2026-11-02T10:00:00-06:00", client: { name: "Ivy Example" },
        lines: [{ kind: "package_sale", amountMinor: 10000, package: { name: "3 massages", sessions: 3 } }],
        tenders: [{ tender: "card", amountMinor: 10000 }],
      },
      {
        entryType: "payment", entryId: card, occurredAt: "2026-11-03T10:00:00-06:00",
        lines: [{ kind: "gift_card_sale", amountMinor: 6000, giftCard: { reference: "GC-1" } }],
        tenders: [{ tender: "cash", amountMinor: 6000 }],
      },
      {
        entryType: "payment", entryId: randomUUID(), occurredAt: "2026-11-04T10:00:00-06:00",
        lines: [{ kind: "gift_card_sale", amountMinor: 2000 }],
        tenders: [{ tender: "cash", amountMinor: 2000 }],
      },
    ];
    const conn = manualConnection(biz.businessId);
    const ingest = async (list: Record<string, unknown>[]) => {
      const inputs = [];
      for (const body of list) inputs.push(...(await manualAdapter.handleWebhook!({ headers: {}, body, authenticatedUserId: actor.userId }, conn)));
      expect((await ledger.ingest(actor, manualAdapter, conn, inputs)).failed).toEqual([]);
    };
    await ingest(bodies);
    const cardId = (await owner().query("SELECT id FROM gift_cards WHERE business_id = $1", [biz.businessId])).rows[0].id as string;
    await ingest([{
      entryType: "payment", entryId: randomUUID(), occurredAt: "2026-11-10T10:00:00-06:00",
      lines: [{ kind: "service", amountMinor: 2500 }],
      tenders: [{ tender: "gift_card", amountMinor: 2500, giftCardRef: `db:${cardId}` }],
    }]);
    const packageId = (await owner().query("SELECT id FROM client_packages WHERE business_id = $1", [biz.businessId])).rows[0].id as string;
    return { biz, actor, ledger, cardId, packageId };
  }

  it("records the package for its client and the gift card by its code", async () => {
    const { actor, ledger, biz, packageId } = await seeded();
    const open = await ledger.tx(actor, (db) => openPackages(db, biz.businessId));
    expect(open).toMatchObject([{ id: packageId, name: "3 massages", client: "Ivy Example", sessionsTotal: 3, sessionsUsed: 0, priceMinor: 10000 }]);
    const refs = (await owner().query("SELECT reference FROM gift_cards WHERE business_id = $1", [biz.businessId])).rows;
    expect(refs).toEqual([{ reference: "GC-1" }]);
  });

  it("spreads a package's price over its sessions, and the last one takes the remainder", async () => {
    const { actor, ledger, biz, packageId } = await seeded();
    const staff = await member(biz.businessId, "staff");
    const values = [];
    for (const day of ["2026-11-05", "2026-11-12", "2026-11-19"]) {
      values.push((await ledger.tx(staff, (db) => redeemSessions(db, biz.businessId, { packageId, occurredAt: `${day}T15:00:00-06:00` }))).valueMinor);
    }
    expect(values).toEqual([3333, 3333, 3334]);
    await expect(ledger.tx(staff, (db) => redeemSessions(db, biz.businessId, { packageId, occurredAt: "2026-11-20T15:00:00-06:00" })))
      .rejects.toThrow(/no sessions left/);
    const p = await ledger.tx(actor, (db) => clientPackage(db, biz.businessId, packageId));
    expect(p).toMatchObject({ sessionsUsed: 3, earnedMinor: 10000, balanceMinor: 0 });
  });

  it("refuses a session over the limit even when two are recorded at once", async () => {
    const { ledger, biz, packageId } = await seeded();
    const staff = await member(biz.businessId, "staff");
    await ledger.tx(staff, (db) => redeemSessions(db, biz.businessId, { packageId, occurredAt: "2026-11-05T15:00:00-06:00", sessions: 2 }));
    // A second tap that skipped the app's check still hits the database trigger.
    await expect(owner().query(
      "INSERT INTO package_redemptions (business_id, client_package_id, occurred_at, sessions, value_minor) VALUES ($1, $2, now(), 2, 1)",
      [biz.businessId, packageId],
    )).rejects.toThrow(/no sessions left/);
  });

  it("lets only an owner or bookkeeper undo a session or change a balance", async () => {
    const { actor, ledger, biz, packageId } = await seeded();
    const staff = await member(biz.businessId, "staff");
    const accountant = await member(biz.businessId, "accountant");
    const use = await ledger.tx(staff, (db) => redeemSessions(db, biz.businessId, { packageId, occurredAt: "2026-11-05T15:00:00-06:00" }));
    await expect(ledger.tx(staff, (db) => voidRedemption(db, biz.businessId, use.id, "oops"))).rejects.toThrow(/owner or bookkeeper/);
    const adj = { kind: "package" as const, reason: "expired" as const, occurredOn: "2026-11-30", amountMinor: -100, packageId };
    await expect(ledger.tx(staff, (db) => adjustBalance(db, biz.businessId, adj))).rejects.toThrow();
    await expect(ledger.tx(accountant, (db) => adjustBalance(db, biz.businessId, adj))).rejects.toThrow();
    await ledger.tx(actor, (db) => voidRedemption(db, biz.businessId, use.id, "oops"));
    expect((await ledger.tx(actor, (db) => clientPackage(db, biz.businessId, packageId)))!.sessionsUsed).toBe(0);
    // A refused write never reached the books.
    expect((await owner().query("SELECT count(*)::int AS n FROM liability_adjustments WHERE business_id = $1", [biz.businessId])).rows[0].n).toBe(0);
  });

  it("values a session from the price after refunds, even for front desk staff", async () => {
    const { actor, ledger, biz, packageId } = await seeded();
    const sale = (await owner().query("SELECT p.external_id FROM client_packages cp JOIN payment_lines l ON l.id = cp.payment_line_id JOIN payments p ON p.id = l.payment_id WHERE cp.id = $1", [packageId])).rows[0];
    const conn = manualConnection(biz.businessId);
    const inputs = await manualAdapter.handleWebhook!({ headers: {}, authenticatedUserId: actor.userId, body: {
      entryType: "refund", entryId: randomUUID(), paymentEntryId: sale.external_id, occurredAt: "2026-11-04T10:00:00-06:00", tender: "card",
      lines: [{ paymentLineKey: "1", amountMinor: 1000 }],
    } }, conn);
    expect((await ledger.ingest(actor, manualAdapter, conn, inputs)).failed).toEqual([]);
    const staff = await member(biz.businessId, "staff");
    const use = await ledger.tx(staff, (db) => redeemSessions(db, biz.businessId, { packageId, occurredAt: "2026-11-05T15:00:00-06:00" }));
    expect(use.valueMinor).toBe(3000);
  });

  it("totals what's owed per card, per package and as of a date", async () => {
    const { actor, ledger, biz, packageId, cardId } = await seeded();
    await ledger.tx(actor, (db) => redeemSessions(db, biz.businessId, { packageId, occurredAt: "2026-11-05T15:00:00-06:00" }));
    await ledger.tx(actor, (db) => adjustBalance(db, biz.businessId, {
      kind: "gift_card", reason: "expired", occurredOn: "2026-11-28", amountMinor: -500, giftCardId: cardId,
    }));
    const b = await ledger.tx(actor, (db) => liabilityBalances(db, biz.businessId, "2026-12-01"));
    expect(b.giftCards.cards.map((c) => [c.reference, c.loadedMinor, c.spentMinor, c.adjustedMinor, c.balanceMinor])).toEqual([
      ["GC-1", 6000, 2500, -500, 3000],
      ["Not linked to a card", 2000, 0, 0, 2000],
    ]);
    expect(b.giftCards.totalMinor).toBe(5000);
    expect(b.packages).toMatchObject({ totalMinor: 6667, items: [{ sessionsUsed: 1, balanceMinor: 6667 }] });
    // Before the gift card was used, and before the package's session.
    const early = await ledger.tx(actor, (db) => liabilityBalances(db, biz.businessId, "2026-11-05"));
    expect([early.giftCards.totalMinor, early.packages.totalMinor]).toEqual([8000, 10000]);
    // An accountant reads the same numbers.
    const accountant = await member(biz.businessId, "accountant");
    expect((await ledger.tx(accountant, (db) => liabilityBalances(db, biz.businessId, "2026-12-01"))).giftCards.totalMinor).toBe(5000);
  });

  it("counts packages when sold on cash books and as sessions are used on accrual books", async () => {
    const { actor, ledger, biz, packageId, cardId } = await seeded();
    await ledger.tx(actor, (db) => redeemSessions(db, biz.businessId, { packageId, occurredAt: "2026-11-05T15:00:00-06:00" }));
    await ledger.tx(actor, (db) => adjustBalance(db, biz.businessId, {
      kind: "gift_card", reason: "expired", occurredOn: "2026-11-28", amountMinor: -500, giftCardId: cardId,
    }));
    const nov = { from: "2026-11-01", to: "2026-12-01" };
    const cash = await ledger.tx(actor, (db) => pnlReport(db, biz.businessId, nov));
    // 100.00 package + 80.00 of gift cards when sold, + 25.00 service, less the 25.00 paid by gift card.
    expect(cash.basis).toBe("cash");
    expect(cash.totals.incomeMinor).toBe(10000 + 8000 + 2500 - 2500);
    await owner().query("UPDATE business_tax_settings SET accounting_basis = 'accrual' WHERE business_id = $1", [biz.businessId]);
    const accrual = await ledger.tx(actor, (db) => pnlReport(db, biz.businessId, nov));
    // The service, one 33.33 session, and 5.00 of the card that expired.
    expect(accrual.basis).toBe("accrual");
    expect(accrual.totals.incomeMinor).toBe(2500 + 3333 + 500);
    expect(accrual.income.find((r) => r.name === "Expired gift cards and packages")?.amountMinor).toBe(500);
  });
});
