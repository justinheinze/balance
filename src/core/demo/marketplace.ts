// Sample books for a marketplace seller.
//
// What onboarding said they sell decides the marketplaces: things bought to
// resell go on a resale app and an auction site, things made go on a handmade
// market, and books sold for them pay monthly royalties. Each sale is one item
// (now and then a bundle of two) that came from a sourcing haul or a batch the
// owner made, so the items screens, cost of goods sold and profit by item all
// have something to show. The marketplace collects and pays the sales tax,
// takes its fees, sells the shipping label, and pays out on its own schedule.
// A few items stay on the shelf for the year-end inventory.
//
// Same rules as the other generators: pure, repeatable, every name made up,
// no platform names, every sourced row stored with the canonical draft it
// would have arrived as.

import { DateTime } from "luxon";
import type { CanonicalRecord } from "../canonical";
import { DEMO_SOURCE, DEMO_TABLES, idFor, rng, type DemoDataset, type DemoInput, type DemoTable, type ReceiptPlan } from "./generate";

type Row = Record<string, unknown>;

interface Market {
  key: string;
  name: string;
  /** Percent of item plus shipping, in basis points, and a flat amount per order. */
  feeBps: number;
  feeFlat: number;
  /** The seller buys the label from the marketplace (true) or the buyer's shipping is passed through (false). */
  sellerLabel: boolean;
  /** Days between payouts. */
  payoutEvery: number;
  bank: string;
  /** Share of sales. */
  weight: number;
}

const RESALE: Market = { key: "resale", name: "Resale app (sample)", feeBps: 2000, feeFlat: 0, sellerLabel: false, payoutEvery: 14, bank: "RESALE APP PAYOUT SAMPLE", weight: 5 };
const AUCTIONS: Market = { key: "auctions", name: "Online auctions (sample)", feeBps: 1325, feeFlat: 40, sellerLabel: true, payoutEvery: 7, bank: "AUCTION SITE PAYOUT SAMPLE", weight: 3 };
const HANDMADE: Market = { key: "handmade", name: "Handmade market (sample)", feeBps: 950, feeFlat: 45, sellerLabel: true, payoutEvery: 7, bank: "HANDMADE MKT DEPOSIT SAMPLE", weight: 4 };
const BOOKS = { key: "books", name: "Book royalties (sample)", bank: "BOOK ROYALTIES SAMPLE" };

/** Things found on sourcing trips, with what one usually costs and sells for. */
const FINDS = [
  { name: "Denim jacket", sku: "DJ", cost: [400, 1200], price: [3200, 5800] },
  { name: "Leather boots", sku: "BT", cost: [800, 2000], price: [4500, 9500] },
  { name: "Wool sweater", sku: "SW", cost: [300, 900], price: [2200, 4200] },
  { name: "Vintage band tee", sku: "TE", cost: [200, 600], price: [2500, 6500] },
  { name: "Designer handbag", sku: "HB", cost: [1500, 4500], price: [8500, 18000] },
  { name: "Silk scarf", sku: "SC", cost: [150, 500], price: [1500, 3200] },
  { name: "Film camera", sku: "CA", cost: [1000, 3000], price: [6000, 14000] },
  { name: "Cast iron skillet", sku: "SK", cost: [400, 1000], price: [2800, 5200] },
] as const;
/** Things the owner makes, one batch at a time. */
const MADE = [
  { name: "Hand-thrown mug", sku: "MG", cost: [350, 600], price: [2800, 3800] },
  { name: "Soy candle", sku: "CN", cost: [250, 400], price: [1800, 2600] },
  { name: "Art print", sku: "PR", cost: [150, 300], price: [1500, 3500] },
] as const;
const BOOK_TITLES = ["The Sample Garden (a made-up novel)", "Placeholder Recipes, Volume 1"];

interface Vendor { key: string; name: string; bank: string }
const VENDORS: Vendor[] = [
  { key: "thrift", name: "Sample Thrift Store", bank: "SAMPLE THRIFT STORE" },
  { key: "estate", name: "Example Estate Sales", bank: "EXAMPLE ESTATE SALES" },
  { key: "craft", name: "Sample Craft Supply", bank: "SAMPLE CRAFT SUPPLY" },
  { key: "packing", name: "Example Packaging Co", bank: "EXAMPLE PACKAGING CO" },
  { key: "post", name: "Sample Post Office", bank: "SAMPLE POST OFFICE" },
  { key: "lister", name: "Sample Listing Tool", bank: "SAMPLE LISTING TOOL" },
  { key: "editor", name: "Example Book Editing (sample)", bank: "EXAMPLE BOOK EDITING" },
  { key: "phone", name: "Example Mobile (sample)", bank: "EXAMPLE MOBILE SAMPLE" },
  { key: "cpa", name: "Example Bookkeeping Co", bank: "EXAMPLE BOOKKEEPING CO" },
  { key: "bank", name: "First Sample Bank", bank: "MONTHLY SERVICE FEE" },
  { key: "treasury", name: "Estimated tax payment (sample)", bank: "ESTIMATED TAX PMT SAMPLE" },
  { key: "market", name: "Corner Market (sample)", bank: "CORNER MARKET SAMPLE" },
];

const pct = (minor: number, bps: number) => Math.round((minor * bps) / 10000);
const isoDate = (d: DateTime) => d.toISODate()!;
/** A price that ends the way sellers price things: whole dollars, or .99. */
const priced = (minor: number, nines: boolean) => Math.max(100, Math.round(minor / 100) * 100 - (nines ? 1 : 0));

export function generateMarketplaceBooks(input: DemoInput): DemoDataset {
  const { businessId, userId, currency } = input;
  const tz = input.timeZone;
  const r = rng(`${businessId}:demo`);
  const now = DateTime.fromJSDate(input.now, { zone: tz });
  const today = now.startOf("day");
  const start = DateTime.fromObject({ year: now.month >= 4 ? now.year : now.year - 1, month: 1, day: 1 }, { zone: tz });

  const p = input.profile;
  const sells = new Set(p.marketplaceSells?.length ? p.marketplaceSells : ["resale", "made"]);
  const resale = sells.has("resale");
  const made = sells.has("made");
  const royalties = sells.has("royalties");
  const personal = p.sellsPersonalItems !== false && resale;
  const bank = p.bankFeedMode !== "none";
  const markets: Market[] = [...(resale ? [RESALE, AUCTIONS] : []), ...(made ? [HANDMADE] : [])];
  const taxBps = 725;

  const cat = (key: string) => {
    const id = input.categories[key];
    if (!id) throw new Error(`Category ${key} is missing`);
    return id;
  };
  const def = (purpose: string) => input.defaults[purpose] ?? null;

  const rows = Object.fromEntries(DEMO_TABLES.map((t) => [t, [] as Row[]])) as unknown as Record<DemoTable, Row[]>;
  const receipts: ReceiptPlan[] = [];
  function sourced(table: string, recordId: string, draft: CanonicalRecord, at: DateTime, details: Row = {}, connection: string | null = null): string {
    const rawId = idFor(businessId, `raw:${table}:${draft.externalId}`);
    rows.raw_events.push({
      id: rawId, business_id: businessId, connection_id: connection, source: DEMO_SOURCE, external_id: draft.externalId,
      payload: draft, received_at: at.toUTC().toISO(), received_by: userId, normalized_at: at.toUTC().toISO(),
    });
    rows.external_refs.push({
      id: idFor(businessId, `ref:${table}:${draft.externalId}`), business_id: businessId, record_table: table,
      record_id: recordId, source: DEMO_SOURCE, external_id: draft.externalId, raw_event_id: rawId, details,
      created_at: at.toUTC().toISO(),
    });
    return rawId;
  }
  const stamp = (at: DateTime) => ({ created_by: userId, created_at: at.toUTC().toISO() });

  // ------------------------------------------------------------ sources and accounts
  const connOf = (key: string) => idFor(businessId, `connection:${key}`);
  const bankConn = idFor(businessId, "connection:bank");
  const connection = (id: string, name: string) => rows.connections.push({
    id, business_id: businessId, adapter_key: DEMO_SOURCE, display_name: name, status: "active", settings: {},
    connected_by: userId, last_synced_at: now.toUTC().toISO(), created_at: start.toUTC().toISO(),
  });
  for (const m of markets) connection(connOf(m.key), m.name);
  if (royalties) connection(connOf(BOOKS.key), BOOKS.name);
  if (bank) connection(bankConn, "Bank feed (sample)");

  const checking = idFor(businessId, "account:checking");
  const creditCard = idFor(businessId, "account:card");
  rows.accounts.push(
    { id: checking, business_id: businessId, type: "checking", nickname: "Business checking (sample)", last_four: "4821", currency },
    { id: creditCard, business_id: businessId, type: "credit_card", nickname: "Business credit card (sample)", last_four: "7730", currency },
  );

  const payees = new Map<string, { id: string; ext: string; name: string; bank: string }>();
  for (const v of VENDORS) {
    const ext = `vendor-${v.key}`;
    const id = idFor(businessId, `party:${ext}`);
    const draft: CanonicalRecord = { type: "party", externalId: ext, partyType: "vendor", displayName: v.name, is1099Contractor: false };
    rows.parties.push({
      id, business_id: businessId, type: "vendor", display_name: v.name, email: null, phone: null, is_1099_contractor: false,
      pay_arrangement: null, w9_on_file: false, source: DEMO_SOURCE, external_id: ext, raw_event_id: sourced("parties", id, draft, start), ...stamp(start),
    });
    payees.set(v.key, { id, ext, name: v.name, bank: v.bank });
  }
  const payee = (key: string) => payees.get(key)!;

  const monthStarts: DateTime[] = [];
  for (let m = start; m <= today; m = m.plus({ months: 1 })) monthStarts.push(m);
  const onDay = (m: DateTime, day: number) => m.set({ day: Math.min(day, m.daysInMonth!) });

  // ------------------------------------------------------------ expenses
  interface ExpenseRec { id: string; date: DateTime; amount: number; account: string | null; bankText: string }
  const expenses: ExpenseRec[] = [];
  let expenseSeq = 0;
  function expense(date: DateTime, vendorKey: string, lines: { category: string | null; amountMinor: number; useBps?: number; label?: string }[],
    account: string | null, opts: { memo?: string; bankText?: string; receipt?: boolean } = {}): string | null {
    if (date > today) return null;
    const ext = `exp-${String(++expenseSeq).padStart(4, "0")}`;
    const id = idFor(businessId, `expense:${ext}`);
    const v = payee(vendorKey);
    const amount = lines.reduce((s, l) => s + l.amountMinor, 0);
    const at = date.set({ hour: 12 });
    const draft: CanonicalRecord = {
      type: "expense", externalId: ext, incurredOn: isoDate(date), vendorRef: v.ext, paymentAccountId: account ?? undefined,
      amountMinor: amount, memo: opts.memo,
      lines: lines.map((l, i) => ({ key: String(i + 1), categoryId: l.category ?? undefined, amountMinor: l.amountMinor, businessUseBps: l.useBps ?? 10000 })),
    };
    rows.expenses.push({
      id, business_id: businessId, incurred_on: isoDate(date), vendor_party_id: v.id, payment_account_id: account, currency,
      amount_minor: amount, memo: opts.memo ?? null, source: DEMO_SOURCE, external_id: ext,
      raw_event_id: sourced("expenses", id, draft, at), app_id: null, ...stamp(at),
    });
    lines.forEach((l, i) => rows.expense_lines.push({
      id: idFor(businessId, `expline:${ext}:${i + 1}`), business_id: businessId, expense_id: id, line_key: String(i + 1),
      category_id: l.category, amount_minor: l.amountMinor, business_use_bps: l.useBps ?? 10000,
    }));
    const threshold = input.tax.receiptThresholdMinor ?? 0;
    if (opts.receipt !== false && lines.every((l) => l.category !== null) && amount >= threshold && r.chance(0.9)) {
      receipts.push({
        expenseId: id, vendor: v.name, date: isoDate(date), totalMinor: amount,
        items: lines.map((l) => ({ label: l.label ?? opts.memo ?? "Purchase", amountMinor: l.amountMinor })),
        uploadedAt: date.plus({ days: r.int(0, 3) }).set({ hour: 17 }).toUTC().toISO()!,
      });
    }
    expenses.push({ id, date, amount, account, bankText: opts.bankText ?? v.bank });
    return id;
  }
  const cents = (lo: number, hi: number) => r.int(lo, hi) * 100 + r.pick([0, 0, 25, 49, 50, 99]);

  // ------------------------------------------------------------ items
  interface Stock { id: string; name: string; sku: string; cost: number; price: number; acquired: DateTime; personal: boolean; made: boolean }
  const shelf: Stock[] = [];
  const itemRows = new Map<string, Row>();
  let skuSeq = 0;
  function addItem(s: Omit<Stock, "id" | "sku"> & { code: string }, lot: string | null, expenseId: string | null, source: string) {
    const sku = `${s.code}-${String(++skuSeq).padStart(3, "0")}`;
    const id = idFor(businessId, `item:${sku}`);
    const row: Row = {
      id, business_id: businessId, name: `${s.name} (sample)`, sku, lot_id: lot, expense_id: expenseId, cost_minor: s.cost,
      acquired_on: isoDate(s.acquired), source, status: "in_stock", left_on: null, sold_payment_id: null, personal: s.personal,
      note: null, ...stamp(s.acquired.set({ hour: 18 })),
    };
    rows.items.push(row);
    itemRows.set(id, row);
    shelf.push({ id, name: `${s.name} (sample)`, sku, cost: s.cost, price: s.price, acquired: s.acquired, personal: s.personal, made: s.made });
  }
  /** A haul or batch bought in one go: the expense, the lot, and its items at an even share of the cost. */
  function lot(date: DateTime, vendorKey: string, name: string, kinds: readonly { name: string; sku: string; cost: readonly number[]; price: readonly number[] }[], count: number, isMade: boolean) {
    if (date > today) return;
    const picks = Array.from({ length: count }, () => r.pick(kinds));
    const total = picks.reduce((s, k) => s + r.int(k.cost[0]!, k.cost[1]!), 0);
    const exp = expense(date, vendorKey, [{ category: cat("asset_inventory"), amountMinor: total, label: name }], creditCard, { memo: name });
    const lotId = idFor(businessId, `lot:${isoDate(date)}:${vendorKey}`);
    rows.item_lots.push({ id: lotId, business_id: businessId, name, total_minor: total, acquired_on: isoDate(date), expense_id: exp, ...stamp(date.set({ hour: 18 })) });
    const each = Math.floor(total / count);
    picks.forEach((k, i) => addItem({
      name: k.name, code: k.sku, cost: each + (i < total - each * count ? 1 : 0), price: priced(r.int(k.price[0]!, k.price[1]!), r.chance(0.3)),
      acquired: date, personal: false, made: isMade,
    }, lotId, null, isMade ? "made it" : vendorKey === "estate" ? "estate sale" : "thrift store"));
  }

  for (const m of monthStarts) {
    if (resale) {
      lot(onDay(m, r.int(2, 6)), "thrift", "Thrift store haul", FINDS, r.int(6, 10), false);
      if (r.chance(0.5)) lot(onDay(m, r.int(14, 20)), "estate", "Estate sale finds", FINDS, r.int(3, 6), false);
    }
    if (made) lot(onDay(m, r.int(1, 8)), "craft", "Batch of handmade goods", MADE, r.int(8, 12), true);
  }
  // The owner's own things, sold on the same account: no cost on the books.
  if (personal) {
    addItem({ name: "Own winter coat", code: "OWN", cost: 0, price: 4500, acquired: start, personal: true, made: false }, null, null, "my closet");
    addItem({ name: "Own sneakers", code: "OWN", cost: 0, price: 3800, acquired: start, personal: true, made: false }, null, null, "my closet");
  }

  // ------------------------------------------------------------ sales, fees and payouts
  interface PaymentRec { ext: string; id: string; at: DateTime; gross: number; lineIds: string[]; market: string }
  interface Pending { pay: PaymentRec; fees: { ext: string; amount: number }[]; refunds: { ext: string; amount: number }[] }
  const pending = new Map<string, Pending[]>();
  let paymentSeq = 0;
  function payment(at: DateTime, market: string, lines: { key: string; kind: string; amountMinor: number }[], listing: { title: string; sku?: string }, isPersonal: boolean): PaymentRec {
    const gross = lines.reduce((s, l) => s + l.amountMinor, 0);
    const ext = `order-${String(++paymentSeq).padStart(5, "0")}`;
    const id = idFor(businessId, `payment:${ext}`);
    const conn = connOf(market);
    const draft: CanonicalRecord = {
      type: "payment", externalId: ext, occurredAt: at.toUTC().toISO()!, status: "completed", grossMinor: gross,
      lines: lines.map((l) => ({ key: l.key, kind: l.kind as never, amountMinor: l.amountMinor, quantity: 1 })),
      tenders: [{ key: "marketplace", tender: "other", amountMinor: gross }], listing,
    };
    rows.payments.push({
      id, business_id: businessId, occurred_at: at.toUTC().toISO(), party_id: null, status: "completed", currency,
      gross_minor: gross, source: DEMO_SOURCE, external_id: ext, raw_event_id: sourced("payments", id, draft, at, {}, conn),
      sold_for_you: false, product_key: null, listing_title: listing.title, listing_sku: listing.sku ?? null, personal: isPersonal, ...stamp(at),
    });
    const lineIds = lines.map((l) => {
      const lineId = idFor(businessId, `line:${ext}:${l.key}`);
      rows.payment_lines.push({
        id: lineId, business_id: businessId, payment_id: id, line_key: l.key, kind: l.kind, amount_minor: l.amountMinor,
        quantity: 1, practitioner_party_id: null, category_id: def(`payment_line:${l.kind}`), taxable: null, sales_tax_rate_id: null, gift_card_id: null,
      });
      return lineId;
    });
    rows.payment_tenders.push({
      id: idFor(businessId, `tender:${ext}:marketplace`), business_id: businessId, payment_id: id, tender_key: "marketplace", tender: "other", amount_minor: gross,
      card_brand: null, card_last_four: null, gift_card_id: null,
    });
    const rec = { ext, id, at, gross, lineIds, market };
    const list = pending.get(market) ?? [];
    list.push({ pay: rec, fees: [], refunds: [] });
    pending.set(market, list);
    return rec;
  }
  function fee(ext: string, at: DateTime, pay: PaymentRec, kind: "marketplace" | "shipping_label" | "store_tax", amount: number) {
    const id = idFor(businessId, `fee:${ext}`);
    rows.fees.push({
      id, business_id: businessId, occurred_at: at.toUTC().toISO(), payment_id: pay.id, payout_id: null, currency,
      amount_minor: amount, category_id: def(`fee:${kind}`), source: DEMO_SOURCE, external_id: ext,
      raw_event_id: sourced("fees", id, { type: "fee", externalId: ext, occurredAt: at.toUTC().toISO()!, paymentRef: pay.ext, kind, amountMinor: amount }, at, {}, connOf(pay.market)),
      ...stamp(at),
    });
    pending.get(pay.market)!.find((x) => x.pay === pay)!.fees.push({ ext, amount });
  }
  let refundSeq = 0;
  function refund(pay: PaymentRec, at: DateTime, amount: number) {
    const ext = `refund-${++refundSeq}`;
    const id = idFor(businessId, `refund:${ext}`);
    const draft: CanonicalRecord = {
      type: "refund", externalId: ext, paymentRef: pay.ext, occurredAt: at.toUTC().toISO()!, amountMinor: amount, tender: "other",
      lines: [{ key: "1", paymentLineKey: "item", amountMinor: amount }],
    };
    rows.refunds.push({
      id, business_id: businessId, payment_id: pay.id, occurred_at: at.toUTC().toISO(), currency, amount_minor: amount, tender: "other",
      source: DEMO_SOURCE, external_id: ext, raw_event_id: sourced("refunds", id, draft, at, {}, connOf(pay.market)), ...stamp(at),
    });
    rows.refund_lines.push({ id: idFor(businessId, `refundline:${ext}:1`), business_id: businessId, refund_id: id, line_key: "1", payment_line_id: pay.lineIds[0], amount_minor: amount });
    pending.get(pay.market)!.find((x) => x.pay === pay)!.refunds.push({ ext, amount });
  }
  const sell = (item: Stock, pay: PaymentRec, at: DateTime) => {
    const row = itemRows.get(item.id)!;
    row.status = "sold";
    row.left_on = isoDate(at);
    row.sold_payment_id = pay.id;
  };

  const totalWeight = markets.reduce((s, m) => s + m.weight, 0);
  const pickMarket = (made: boolean) => {
    const open = markets.filter((m) => (made ? m === HANDMADE : m !== HANDMADE));
    let n = r.next() * open.reduce((s, m) => s + m.weight, 0);
    for (const m of open) if ((n -= m.weight) < 0) return m;
    return open[0]!;
  };
  if (totalWeight > 0) {
    for (let d = start; d <= today; d = d.plus({ days: 1 })) {
      // A sale about every other day, two on good ones; the shelf keeps some stock.
      const n = r.chance(0.4) ? r.int(1, 2) : 0;
      for (let k = 0; k < n; k++) {
        const at = d.set({ hour: r.int(7, 22), minute: r.int(0, 59) });
        if (at > now) break;
        // Something that has been on the shelf at least a few days; the oldest are likelier to go.
        const ready = shelf.filter((s) => s.acquired.plus({ days: 3 }) <= d && (s.personal ? d.month >= 3 : true));
        if (ready.length === 0) break;
        const item = ready[Math.floor(Math.pow(r.next(), 1.6) * ready.length)]!;
        const market = item.personal ? RESALE : pickMarket(item.made);
        // A resale-app buyer sometimes bundles a second thing from the same closet.
        const second = market === RESALE && !item.personal && r.chance(0.12)
          ? ready.find((s) => s !== item && !s.personal && !s.made) : undefined;
        const group = second ? [item, second] : [item];
        for (const g of group) shelf.splice(shelf.indexOf(g), 1);
        const itemMinor = second ? Math.round((item.price + second.price) * 0.85) : item.price;
        const shippingMinor = market.sellerLabel ? r.pick([0, 599, 799]) : 0;
        const taxMinor = pct(itemMinor + shippingMinor, taxBps);
        const title = second ? `Bundle: ${item.name} and ${second.name}` : item.name;
        const pay = payment(at, market.key, [
          { key: "item", kind: "product", amountMinor: itemMinor },
          ...(shippingMinor ? [{ key: "shipping", kind: "shipping", amountMinor: shippingMinor }] : []),
          { key: "tax", kind: "store_tax", amountMinor: taxMinor },
        ], { title, ...(second ? {} : { sku: item.sku }) }, item.personal);
        for (const g of group) sell(g, pay, at);
        fee(`${pay.ext}:fee:0`, at, pay, "marketplace", pct(itemMinor + shippingMinor, market.feeBps) + market.feeFlat);
        if (market.sellerLabel) fee(`${pay.ext}:fee:1`, at, pay, "shipping_label", r.pick([545, 645, 899, 1095]));
        fee(`${pay.ext}:tax`, at, pay, "store_tax", taxMinor);
        // Now and then a buyer gets part of their money back for a flaw they found.
        if (r.chance(0.03)) refund(pay, at.plus({ days: r.int(3, 9) }), Math.round(itemMinor * 0.2));
      }
    }
  }

  interface PayoutRec { id: string; arrival: DateTime; net: number; label: string }
  const payouts: PayoutRec[] = [];
  function payout(market: string, ext: string, at: DateTime, arrival: DateTime, batch: Pending[], label: string) {
    const id = idFor(businessId, `payout:${ext}`);
    const gross = batch.reduce((s, x) => s + x.pay.gross, 0);
    const fees = batch.reduce((s, x) => s + x.fees.reduce((t, f) => t + f.amount, 0), 0);
    const refunds = batch.reduce((s, x) => s + x.refunds.reduce((t, f) => t + f.amount, 0), 0);
    const net = gross - fees - refunds;
    const refs = { payments: batch.map((x) => x.pay.ext), refunds: batch.flatMap((x) => x.refunds.map((f) => f.ext)), fees: batch.flatMap((x) => x.fees.map((f) => f.ext)) };
    const status = arrival <= today ? "paid" : "in_transit";
    const draft: CanonicalRecord = {
      type: "payout", externalId: ext, arrivalOn: isoDate(arrival), status, grossMinor: gross, feesMinor: fees, refundsMinor: refunds,
      netMinor: net, destinationAccountId: checking, itemRefs: refs,
    };
    rows.payouts.push({
      id, business_id: businessId, arrival_on: isoDate(arrival), initiated_at: at.toUTC().toISO(), status, destination_account_id: checking,
      currency, gross_minor: gross, fees_minor: fees, refunds_minor: refunds, net_minor: net, source: DEMO_SOURCE, external_id: ext,
      raw_event_id: sourced("payouts", id, draft, at, { itemRefs: refs }, connOf(market)), sold_for_you: false, ...stamp(at),
    });
    for (const x of batch) {
      rows.payout_items.push({ id: idFor(businessId, `pitem:pay:${x.pay.ext}`), business_id: businessId, payout_id: id, payment_id: x.pay.id, refund_id: null, fee_id: null });
      for (const f of x.fees) {
        rows.payout_items.push({ id: idFor(businessId, `pitem:fee:${f.ext}`), business_id: businessId, payout_id: id, payment_id: null, refund_id: null, fee_id: idFor(businessId, `fee:${f.ext}`) });
        rows.fees.find((row) => row.id === idFor(businessId, `fee:${f.ext}`))!.payout_id = id;
      }
      for (const f of x.refunds)
        rows.payout_items.push({ id: idFor(businessId, `pitem:ref:${f.ext}`), business_id: businessId, payout_id: id, payment_id: null, refund_id: idFor(businessId, `refund:${f.ext}`), fee_id: null });
      (rows.raw_events.find((e) => e.id === idFor(businessId, `raw:payments:${x.pay.ext}`))!.payload as { payoutRef?: string }).payoutRef = ext;
    }
    payouts.push({ id, arrival, net, label });
  }
  // Each marketplace pays out what has cleared on its own schedule; the last few days wait for the next one.
  for (const m of markets) {
    const list = pending.get(m.key) ?? [];
    for (let cut = start.plus({ days: m.payoutEvery }); cut <= today; cut = cut.plus({ days: m.payoutEvery })) {
      const batch = list.filter((x) => x.pay.at < cut.minus({ days: 3 }) && x.pay.at >= cut.minus({ days: 3 + m.payoutEvery }));
      if (batch.length === 0) continue;
      payout(m.key, `${m.key}-${isoDate(cut)}`, cut.set({ hour: 9 }), cut.plus({ days: 2 }), batch, m.bank);
    }
  }

  // Book royalties: each month's sales paid about two months after it ends.
  if (royalties) {
    monthStarts.forEach((m, i) => {
      const paid = m.plus({ months: 2 }).endOf("month").startOf("day");
      if (paid > today) return;
      const at = paid.set({ hour: 9 });
      const batch: Pending[] = [];
      BOOK_TITLES.forEach((title, n) => {
        const amount = r.int(40, 160) * 100 + r.int(0, 99) + i * 400 * (n === 0 ? 1 : 0);
        batch.push({ pay: payment(at, BOOKS.key, [{ key: "royalty", kind: "royalty", amountMinor: amount }], { title }, false), fees: [], refunds: [] });
      });
      pending.set(BOOKS.key, []);
      payout(BOOKS.key, `${BOOKS.key}-${m.toFormat("yyyy-MM")}`, at, paid.plus({ days: 1 }), batch, BOOKS.bank);
    });
  }

  // A few things left the shelf without selling.
  const gone = shelf.filter((s) => !s.personal && s.acquired < today.minus({ days: 120 }));
  for (const [s, status] of [[gone[0], "donated"], [gone[1], "kept"], [gone[2], "lost"]] as const) {
    if (!s) continue;
    const row = itemRows.get(s.id)!;
    row.status = status;
    row.left_on = isoDate(s.acquired.plus({ days: 90 }));
    shelf.splice(shelf.indexOf(s), 1);
  }

  // ------------------------------------------------------------ running costs
  for (const m of monthStarts) {
    if (resale || made) {
      expense(onDay(m, 3), "packing", [{ category: cat("exp_packaging"), amountMinor: cents(25, 70), label: "Mailers, tissue and tape" }], creditCard, { memo: "Shipping supplies" });
      expense(onDay(m, 7), "lister", [{ category: cat("exp_software"), amountMinor: 2900 }], creditCard, { memo: "Cross-listing tool" });
      expense(onDay(m, 16), "post", [{ category: cat("exp_shipping"), amountMinor: cents(15, 45), label: "Postage for a return label" }], creditCard, { memo: "Postage" });
    }
    expense(onDay(m, 18), "phone", [{ category: cat("exp_phone"), amountMinor: 8500, useBps: 6000 }], creditCard, { memo: "Phone and internet" });
    expense(m.endOf("month").startOf("day"), "bank", [{ category: cat("exp_bank_fees"), amountMinor: 1200 }], checking, { memo: "Monthly service fee", receipt: false });
    expense(onDay(m, 25), "bank", [{ category: cat("eq_draws"), amountMinor: 80000 }], checking, { memo: "Owner draw", bankText: "TRANSFER TO OWNER SAVINGS", receipt: false });
  }
  const y = start.year;
  const on = (month: number, day: number) => DateTime.fromObject({ year: y, month, day }, { zone: tz });
  expense(on(1, 28), "cpa", [{ category: cat("exp_professional"), amountMinor: 35000, label: "Year-end bookkeeping review" }], checking, { memo: "Bookkeeping review" });
  if (royalties) expense(on(2, 20), "editor", [{ category: cat("exp_professional"), amountMinor: 60000, label: "Copy edit, second book" }], creditCard, { memo: "Book editing" });

  if (input.tax.setAsideBps !== null) {
    const sched = input.tax.estimatePeriods === "uneven"
      ? [[1, 4, 4, 15], [4, 6, 6, 15], [6, 9, 9, 15]]
      : [[1, 4, 4, 15], [4, 7, 7, 15], [7, 10, 10, 15]];
    for (const [fm, tm, dm, dd] of sched as [number, number, number, number][]) {
      const from = DateTime.fromObject({ year: y, month: fm, day: 1 }, { zone: tz });
      const to = DateTime.fromObject({ year: y, month: tm, day: 1 }, { zone: tz });
      const due = DateTime.fromObject({ year: y, month: dm, day: dd }, { zone: tz });
      if (due > today) continue;
      const income = rows.payments.filter((x) => DateTime.fromISO(x.occurred_at as string) >= from && DateTime.fromISO(x.occurred_at as string) < to)
        .reduce((s, x) => s + (x.gross_minor as number), 0);
      const amount = Math.floor(pct(Math.round(income * 0.4), input.tax.setAsideBps) / 5000) * 5000;
      if (amount > 0) expense(due, "treasury", [{ category: cat("eq_estimated_tax"), amountMinor: amount }], checking, { memo: "Estimated tax payment", receipt: false });
    }
  }

  // A recent purchase nobody has categorized yet.
  expense(today.minus({ days: 3 }), "market", [{ category: null, amountMinor: 1840 }], null, { memo: "Bubble wrap and snacks" });

  // ------------------------------------------------------------ bank lines
  let bankSeq = 0;
  function bankLine(account: string, date: DateTime, amount: number, description: string, match: { payout?: string; expense?: string } = {}) {
    if (date > today) return null;
    const ext = `bank-${String(++bankSeq).padStart(5, "0")}`;
    const id = idFor(businessId, `bank:${ext}`);
    const at = date.set({ hour: 6 });
    rows.bank_transactions.push({
      id, business_id: businessId, account_id: account, posted_on: isoDate(date), currency, amount_minor: amount, description,
      matched_payout_id: match.payout ?? null, matched_expense_id: match.expense ?? null, matched_payment_id: null,
      source: DEMO_SOURCE, external_id: ext,
      raw_event_id: sourced("bank_transactions", id, { type: "bank_transaction", externalId: ext, accountId: account, postedOn: isoDate(date), amountMinor: amount, description }, at, {}, bankConn),
      ...stamp(at),
    });
    return id;
  }
  const dismiss = (recordId: string, at: DateTime) => rows.review_dismissals.push({
    id: idFor(businessId, `dismiss:${recordId}`), business_id: businessId, kind: "bank_line", record_table: "bank_transactions",
    record_id: recordId, reason: "transfer", dismissed_by: userId, dismissed_at: at.toUTC().toISO(),
  });
  if (bank) {
    const landed = payouts.filter((x) => x.arrival <= today).sort((a, b) => a.arrival.toMillis() - b.arrival.toMillis());
    landed.forEach((po, i) => bankLine(checking, po.arrival, po.net, po.label, i === landed.length - 1 ? {} : { payout: po.id }));
    const paid = expenses.filter((e) => e.account);
    const lastCard = paid.filter((e) => e.account === creditCard).slice(-1)[0];
    for (const e of paid) {
      const posted = e.account === creditCard ? e.date : e.date.plus({ days: r.int(0, 2) });
      bankLine(e.account!, posted > today ? today : posted, -e.amount, e.bankText, e === lastCard ? {} : { expense: e.id });
    }
    for (const m of monthStarts.slice(1)) {
      const prev = m.minus({ months: 1 });
      const owed = expenses.filter((e) => e.account === creditCard && e.date.hasSame(prev, "month")).reduce((s, e) => s + e.amount, 0);
      const date = onDay(m, 6);
      if (owed === 0 || date > today) continue;
      const out = bankLine(checking, date, -owed, "PAYMENT TO BUSINESS CARD");
      const inn = bankLine(creditCard, date, owed, "PAYMENT RECEIVED THANK YOU");
      if (out) dismiss(out, date.plus({ days: 1 }));
      if (inn) dismiss(inn, date.plus({ days: 1 }));
    }
    bankLine(creditCard, today.minus({ days: 1 }), -3480, "SAMPLE THRIFT STORE");
  }

  // A rule the owner set up: packaging orders go to packaging.
  rows.categorization_rules.push({
    id: idFor(businessId, "rule:packaging"), business_id: businessId, name: "Packaging orders", priority: 100,
    conditions: { applies_to: "bank_transaction", description_contains: "PACKAGING", direction: "out" },
    category_id: cat("exp_packaging"), active: true, auto_apply: false, vendor_party_id: payee("packing").id, ...stamp(start),
  });

  return {
    rows,
    receipts,
    summary: {
      from: isoDate(start), to: isoDate(today), payments: rows.payments.length, expenses: rows.expenses.length,
      bankLines: rows.bank_transactions.length, deposits: rows.payouts.length,
    },
  };
}
