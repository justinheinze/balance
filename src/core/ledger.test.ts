// The write pipeline sends a run of raw events to the database before it reads
// any answer (src/core/ledger.ts). These check that doing so changes nothing
// an import can see: the same story is told over a connection that sends
// ahead and over one that waits for every answer, and both must leave the
// same books and report the same problems, in the same order.
// Fake data only.

import { afterAll, describe, expect, it } from "vitest";
import pg from "pg";
import type { Adapter, RawEvent, RawEventInput } from "./adapter";
import { Ledger, manualConnection, type IngestResult } from "./ledger";
import { closePools, hasDb, newBusiness, owner } from "../../tests/helpers/db";

/** An adapter whose raw events already hold their drafts, so a test can say exactly what arrives. */
const drafts = { key: "manual", displayName: "Drafts", capabilities: ["payments"], normalize: (raw: RawEvent) => (raw.payload as { drafts: never[] }).drafts } as unknown as Adapter;

const event = (id: string, records: unknown[], more: Partial<RawEventInput> = {}): RawEventInput => ({
  source: "manual", externalId: `raw-${id}`, payload: { drafts: records }, ...more,
});
const at = "2026-03-02T15:00:00Z";
const card = (amountMinor: number) => [{ key: "t1", tender: "card", amountMinor }];
const payment = (externalId: string, grossMinor: number, more: Record<string, unknown> = {}) => ({
  type: "payment", externalId, occurredAt: at, grossMinor,
  lines: [{ key: "service", kind: "service", amountMinor: grossMinor }], tenders: card(grossMinor), ...more,
});
const NOBODY = "db:00000000-0000-4000-8000-000000000000";

/** Everything the pipeline does, with failures of every kind between records that must still be written. */
function story(accountId: string): RawEventInput[] {
  const bank = (n: number, account = accountId) =>
    event(`bank-${n}`, [{ type: "bank_transaction", externalId: `bank-${n}`, accountId: account, postedOn: "2026-03-03", amountMinor: -(1000 + n), description: `SUPPLY CO ${n}` }]);
  return [
    event("c1", [{ type: "party", externalId: "c1", partyType: "client", displayName: "Ada Fake" }]),
    event("pr1", [{ type: "party", externalId: "pr1", partyType: "practitioner", displayName: "Bea Fake", is1099Contractor: true }]),
    event("p1", [payment("p1", 10000, {
      partyRef: "c1",
      lines: [{ key: "service", kind: "service", amountMinor: 9000, practitionerRef: "pr1" }, { key: "tip", kind: "tip", amountMinor: 1000 }],
    })]),
    // A client that was never imported.
    event("p2", [payment("p2", 4000, { partyRef: "nobody" })]),
    event("e1", [{ type: "expense", externalId: "e1", incurredOn: "2026-03-02", amountMinor: 2500, memo: "Towels", lines: [{ key: "l1", amountMinor: 2500 }] }]),
    // Not a record at all: refused before anything is written.
    event("p3", [{ type: "payment", externalId: "p3" }]),
    event("r1", [{ type: "refund", externalId: "r1", paymentRef: "p1", occurredAt: at, amountMinor: 500, tender: "card", lines: [{ key: "a", paymentLineKey: "nope", amountMinor: 500 }] }]),
    event("r2", [{ type: "refund", externalId: "r2", paymentRef: "p1", occurredAt: at, amountMinor: 500, tender: "card", lines: [{ key: "a", paymentLineKey: "tip", amountMinor: 500 }] }]),
    event("r3", [{ type: "refund", externalId: "r3", paymentRef: "p-missing", occurredAt: at, amountMinor: 500, tender: "card", lines: [{ key: "a", paymentLineKey: "tip", amountMinor: 500 }] }]),
    // More than the line was: only the check that runs once the whole record is in catches this.
    event("r4", [{ type: "refund", externalId: "r4", paymentRef: "p1", occurredAt: at, amountMinor: 5000, tender: "card", lines: [{ key: "a", paymentLineKey: "tip", amountMinor: 5000 }] }]),
    // The same events again, in the same file: one that failed is tried again, one that worked is not.
    event("p2", [payment("p2", 4000, { partyRef: "nobody" })]),
    event("c1", [{ type: "party", externalId: "c1", partyType: "client", displayName: "Ada Fake" }]),
    // Two records from one event, the second leaning on the first.
    event("g1", [
      { type: "gift_card", externalId: "g1", reference: "GC-1", partyRef: "c1" },
      payment("p7", 35000, {
        partyRef: "c1",
        lines: [
          { key: "pkg", kind: "package_sale", amountMinor: 30000, package: { name: "Five pack", sessions: 5 } },
          { key: "gc", kind: "gift_card_sale", amountMinor: 5000, giftCardRef: "g1" },
        ],
      }),
    ]),
    event("p8", [payment("p8", 2000, { tenders: [{ key: "t1", tender: "gift_card", amountMinor: 2000, giftCardRef: "g1" }] })]),
    // Products: these stop to ask what is already known about the product.
    event("p4", [payment("p4", 499, { product: { key: "app.pro", title: "Pro" }, lines: [{ key: "sale", kind: "digital_sale", amountMinor: 499 }] })]),
    event("p5", [payment("p5", 199, {
      product: { key: "app.pro.coins", title: "Coins", app: { key: "app.pro", title: "Pro" } }, lines: [{ key: "sale", kind: "in_app_purchase", amountMinor: 199 }],
    })]),
    event("p9", [payment("p9", 300, { partyRef: "nobody", product: { key: "app.other", title: "Other" }, lines: [{ key: "sale", kind: "digital_sale", amountMinor: 300 }] })]),
    // A fee that names a payout before it arrives, the payout, then two records it lists.
    event("f1", [{ type: "fee", externalId: "f1", occurredAt: at, paymentRef: "p1", payoutRef: "po1", amountMinor: 300 }]),
    event("po1", [{
      type: "payout", externalId: "po1", arrivalOn: "2026-03-04", grossMinor: 10000, feesMinor: 300, refundsMinor: 0, netMinor: 9700,
      itemRefs: { payments: ["p1", "p6"], refunds: ["r2"], fees: ["f2"] },
    }]),
    event("p6", [payment("p6", 1500)]),
    event("f2", [{ type: "fee", externalId: "f2", occurredAt: at, amountMinor: 45 }]),
    event("f3", [{ type: "fee", externalId: "f3", occurredAt: at, payoutRef: "po1", amountMinor: 20 }]),
    event("e2", [{ type: "expense", externalId: "e2", incurredOn: "2026-03-02", vendorRef: NOBODY, amountMinor: 900, lines: [{ key: "l1", amountMinor: 900 }] }]),
    // Never replaces what is already here; goes in when nothing is.
    event("c1-estimate", [{ type: "party", externalId: "c9", partyType: "client", displayName: "Estimate" }], { skipIfStored: ["raw-c1"] }),
    event("c2", [{ type: "party", externalId: "c2", partyType: "vendor", displayName: "Linen Fake" }], { skipIfStored: ["raw-never"] }),
    // A long file, with bad rows far enough apart and close enough together to
    // land at the start, the middle and the end of what is sent ahead.
    ...Array.from({ length: 150 }, (_, n) => bank(n, [0, 10, 70, 71, 149].includes(n) ? "00000000-0000-4000-8000-00000000dead" : accountId)),
  ];
}
/** Later, the source sends a payment again with its tip taken off. */
const nextDay = [
  event("p8", [payment("p8", 1200, { tenders: [{ key: "t1", tender: "gift_card", amountMinor: 1200, giftCardRef: "g1" }] })]),
  event("p6", [payment("p6", 1500, { lines: [{ key: "service", kind: "service", amountMinor: 1000 }, { key: "product", kind: "product", amountMinor: 500 }] })]),
  event("p7", [payment("p7", 30000, { partyRef: "c1", lines: [{ key: "pkg", kind: "package_sale", amountMinor: 30000, package: { name: "Six pack", sessions: 6 } }] })]),
];

const noIds = (text: string) => text.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, (id) => (NOBODY.endsWith(id) || id.endsWith("dead") ? id : "<id>"));
const told = (r: IngestResult) => ({
  inserted: r.inserted, duplicates: r.duplicates, retried: r.retried,
  failed: r.failed.map((f) => ({ externalId: f.externalId, error: noIds(f.error) })),
  records: r.records.map((x) => `${x.type} ${x.externalId} ${/^[0-9a-f-]{36}$/.test(x.id) ? "id" : x.id}`),
});

/** The books of one business, with every id replaced by what it points at. */
async function books(businessId: string) {
  const q = async (sql: string) => (await owner().query(sql, [businessId])).rows;
  return {
    raw: (await q(`SELECT external_id, normalized_at IS NOT NULL AS normalized, normalize_error, payload::text FROM raw_events WHERE business_id = $1 ORDER BY external_id, payload::text`))
      .map((r) => ({ ...r, normalize_error: r.normalize_error && noIds(r.normalize_error) })),
    parties: await q(`SELECT external_id, type, display_name, is_1099_contractor FROM parties WHERE business_id = $1 ORDER BY external_id`),
    payments: await q(`SELECT p.external_id, p.gross_minor, p.status, p.currency, p.product_key, c.external_id AS party
                         FROM payments p LEFT JOIN parties c ON c.id = p.party_id WHERE p.business_id = $1 ORDER BY p.external_id`),
    lines: await q(`SELECT p.external_id AS payment, l.line_key, l.kind, l.amount_minor, l.voided_at IS NOT NULL AS voided, cat.name AS category,
                           pr.external_id AS practitioner, g.external_id AS gift_card
                      FROM payment_lines l JOIN payments p ON p.id = l.payment_id LEFT JOIN categories cat ON cat.id = l.category_id
                      LEFT JOIN parties pr ON pr.id = l.practitioner_party_id LEFT JOIN gift_cards g ON g.id = l.gift_card_id
                     WHERE l.business_id = $1 ORDER BY 1, 2`),
    tenders: await q(`SELECT p.external_id AS payment, t.tender_key, t.tender, t.amount_minor, t.voided_at IS NOT NULL AS voided, g.external_id AS gift_card
                        FROM payment_tenders t JOIN payments p ON p.id = t.payment_id LEFT JOIN gift_cards g ON g.id = t.gift_card_id
                       WHERE t.business_id = $1 ORDER BY 1, 2`),
    packages: await q(`SELECT k.name, k.kind, k.sessions_total, k.price_minor, c.external_id AS party, l.line_key
                         FROM client_packages k JOIN payment_lines l ON l.id = k.payment_line_id LEFT JOIN parties c ON c.id = k.party_id
                        WHERE k.business_id = $1 ORDER BY 1`),
    refunds: await q(`SELECT r.external_id, r.amount_minor, r.currency, p.external_id AS payment,
                             (SELECT json_agg(json_build_array(rl.line_key, pl.line_key, rl.amount_minor) ORDER BY rl.line_key)
                                FROM refund_lines rl JOIN payment_lines pl ON pl.id = rl.payment_line_id WHERE rl.refund_id = r.id) AS lines
                        FROM refunds r JOIN payments p ON p.id = r.payment_id WHERE r.business_id = $1 ORDER BY 1`),
    fees: await q(`SELECT f.external_id, f.amount_minor, p.external_id AS payment, o.external_id AS payout, cat.name AS category
                     FROM fees f LEFT JOIN payments p ON p.id = f.payment_id LEFT JOIN payouts o ON o.id = f.payout_id
                     LEFT JOIN categories cat ON cat.id = f.category_id WHERE f.business_id = $1 ORDER BY 1`),
    payouts: await q(`SELECT external_id, arrival_on::text, gross_minor, fees_minor, refunds_minor, net_minor FROM payouts WHERE business_id = $1 ORDER BY 1`),
    payoutItems: await q(`SELECT o.external_id AS payout, p.external_id AS payment, r.external_id AS refund, f.external_id AS fee
                            FROM payout_items i JOIN payouts o ON o.id = i.payout_id LEFT JOIN payments p ON p.id = i.payment_id
                            LEFT JOIN refunds r ON r.id = i.refund_id LEFT JOIN fees f ON f.id = i.fee_id
                           WHERE i.business_id = $1 ORDER BY 1, 2, 3, 4`),
    expenses: await q(`SELECT e.external_id, e.amount_minor, e.memo, (SELECT json_agg(json_build_array(l.line_key, l.amount_minor, l.business_use_bps) ORDER BY l.line_key)
                                                                       FROM expense_lines l WHERE l.expense_id = e.id) AS lines
                         FROM expenses e WHERE e.business_id = $1 ORDER BY 1`),
    bank: await q(`SELECT external_id, amount_minor, description, currency FROM bank_transactions WHERE business_id = $1 ORDER BY external_id`),
    refs: await q(`SELECT record_table, external_id, details FROM external_refs WHERE business_id = $1 ORDER BY 1, 2`),
    products: await q(`SELECT ap.product_key, ap.title, a.name AS app, a.archived_at IS NOT NULL AS archived
                         FROM app_products ap JOIN apps a ON a.id = ap.app_id WHERE ap.business_id = $1 ORDER BY 1`),
  };
}

describe.skipIf(!hasDb)("the write pipeline", () => {
  const pools: pg.Pool[] = [];
  afterAll(async () => {
    await Promise.all(pools.map((p) => p.end()));
    await closePools();
  });

  /** Tells the story to a new business over a connection that does or doesn't send ahead. */
  async function tell(pipeline: boolean) {
    const pool = new pg.Pool({ connectionString: process.env.TEST_APP_DATABASE_URL, max: 2, pipeline });
    pools.push(pool);
    const biz = await newBusiness();
    const actor = { userId: biz.ownerUserId, businessId: biz.businessId };
    const ledger = new Ledger(pool);
    const accountId = await ledger.createAccount(actor, { type: "checking", nickname: "Operating" });
    const inputs = story(accountId);
    const connection = manualConnection(biz.businessId);
    const first = await ledger.ingest(actor, drafts, connection, inputs);
    const later = await ledger.ingest(actor, drafts, connection, nextDay);
    const again = await ledger.ingest(actor, drafts, connection, inputs);
    const replayed = await ledger.replay(actor, drafts, connection);
    // The account's id is the one thing in the story that differs from one business to the next.
    const picture = JSON.parse(JSON.stringify(await books(biz.businessId)).replaceAll(accountId, "ACCOUNT"));
    return { first: told(first), later: told(later), again: told(again), replayed: told(replayed), picture };
  }

  it("leaves the same books whether or not statements are sent ahead", async () => {
    const [ahead, oneByOne] = [await tell(true), await tell(false)];
    expect(ahead.first).toEqual(oneByOne.first);
    expect(ahead.later).toEqual(oneByOne.later);
    expect(ahead.again).toEqual(oneByOne.again);
    expect(ahead.replayed).toEqual(oneByOne.replayed);
    expect(ahead.picture).toEqual(oneByOne.picture);
  }, 120_000);

  it("skips only the bad events, and says why in the words it always has", async () => {
    const { first, later, again, picture } = await tell(true);
    // 175 events: one repeat that had worked and one held back are left alone, one repeat that had failed is tried again.
    expect({ inserted: first.inserted, duplicates: first.duplicates, retried: first.retried }).toEqual({ inserted: 172, duplicates: 2, retried: 1 });
    expect(first.failed.map((f) => `${f.externalId}: ${f.error}`.slice(0, 96))).toEqual([
      "raw-p2: parties with external id nobody not imported yet",
      expect.stringMatching(/^raw-p3: \[/),
      "raw-r1: Refund names payment line nope, which does not exist",
      "raw-r3: payments with external id p-missing not imported yet",
      "raw-r4: Refund <id> reverses line <id> beyond its amount or from another payment",
      "raw-p2: parties with external id nobody not imported yet",
      "raw-p9: parties with external id nobody not imported yet",
      `raw-e2: parties ${NOBODY} not found`,
      ...[0, 10, 70, 71, 149].map((n) => expect.stringMatching(new RegExp(`^raw-bank-${n}: insert or update on table "bank_transactions" violates foreign key`))),
    ]);
    // Everything else was written, in the order it arrived.
    expect(first.records.slice(0, 6)).toEqual(["party c1 id", "party pr1 id", "payment p1 id", "expense e1 id", "refund r2 id", "gift_card g1 id"]);
    expect(first.records).toHaveLength(172 - 12 + 1); // every stored event but the 12 that failed, and one event wrote two records
    expect(picture.bank).toHaveLength(145);
    expect(picture.raw.filter((r: { normalize_error: string | null }) => r.normalize_error).length).toBe(12);
    // The product of the sale that failed was not left behind.
    expect(picture.products).toEqual([
      { product_key: "app.pro", title: "Pro", app: "Pro", archived: false },
      { product_key: "app.pro.coins", title: "Coins", app: "Pro", archived: false },
    ]);
    // The payout holds what it listed and what named it, whichever came first.
    expect(picture.payoutItems).toEqual([
      { payout: "po1", payment: "p1", refund: null, fee: null },
      { payout: "po1", payment: "p6", refund: null, fee: null },
      { payout: "po1", payment: null, refund: "r2", fee: null },
      { payout: "po1", payment: null, refund: null, fee: "f1" },
      { payout: "po1", payment: null, refund: null, fee: "f2" },
      { payout: "po1", payment: null, refund: null, fee: "f3" },
    ]);
    expect(picture.fees.map((f: { external_id: string; payout: string | null }) => [f.external_id, f.payout])).toEqual([["f1", "po1"], ["f2", "po1"], ["f3", "po1"]]);
    // New versions change the record in place; a line the new version lacks is struck out, never deleted.
    expect(later).toMatchObject({ inserted: 3, failed: [], records: ["payment p8 id", "payment p6 id", "payment p7 id"] });
    const lines = (payment: string) => picture.lines.filter((l: { payment: string }) => l.payment === payment).map((l: { line_key: string; amount_minor: string; voided: boolean }) => [l.line_key, Number(l.amount_minor), l.voided]);
    expect(lines("p6")).toEqual([["product", 500, false], ["service", 1000, false]]);
    expect(lines("p7")).toEqual([["gc", 5000, true], ["pkg", 30000, false]]);
    expect(picture.packages).toEqual([{ name: "Six pack", kind: "package", sessions_total: 6, price_minor: "30000", party: "c1", line_key: "pkg" }]);
    // The same file again: nothing new, and only the events that failed are tried again.
    expect({ inserted: again.inserted, records: again.records.length }).toEqual({ inserted: 0, records: 0 });
    expect(again.retried).toBe(again.failed.length);
  }, 120_000);
});
