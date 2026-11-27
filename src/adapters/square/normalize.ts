// Turns the processor's payment and payout objects into canonical records.
// Pure: the same raw event and settings always give the same records.
//
// One canonical payment per processor payment (tender). An order paid with
// cash and a card is two payments, so each deposit only counts the card
// part; the order's lines are split across its payments in proportion.

import type { BusinessContext, Connection } from "@/core/adapter";
import type { CanonicalRecord, FeeDraft, GiftCardDraft, PaymentDraft, PayoutDraft, RefundDraft, Tender } from "@/core/canonical";
import { allocate, formatMoney } from "@/core/money";
import { maskDigits } from "@/core/mask";
import type { Money } from "./api";

// ---------------------------------------------------------------------------
// The stored shapes: source objects with only the fields bookkeeping needs.
// Card fingerprints and number prefixes, buyer contact details, addresses
// and free-text notes are dropped before anything is stored.
// ---------------------------------------------------------------------------

export interface SqPayment {
  id: string;
  created_at: string;
  status: string; // APPROVED | PENDING | COMPLETED | CANCELED | FAILED
  source_type?: string;
  amount_money: Money;
  tip_money?: Money;
  total_money?: Money;
  processing_fee?: { type?: string; amount_money: Money }[];
  card_details?: { card?: { card_brand?: string; last_4?: string } };
  external_details?: { type?: string };
  order_id?: string;
  location_id?: string;
  refund_ids?: string[];
}

export interface SqRefund {
  id: string;
  status: string; // PENDING | COMPLETED | REJECTED | FAILED
  created_at: string;
  amount_money: Money;
  payment_id: string;
  order_id?: string;
  processing_fee?: { type?: string; amount_money: Money }[];
}

export interface SqOrder {
  id: string;
  state?: string;
  line_items?: { uid: string; name?: string; quantity?: string; item_type?: string; catalog_object_id?: string;
    gross_sales_money?: Money; total_discount_money?: Money; total_tax_money?: Money }[];
  discounts?: { uid: string; name?: string; applied_money?: Money }[];
  service_charges?: { uid: string; name?: string; applied_money?: Money }[];
  total_money?: Money;
  total_tax_money?: Money;
  total_discount_money?: Money;
  total_tip_money?: Money;
  total_service_charge_money?: Money;
}

export interface PaymentBundle {
  kind: "payment";
  payment: SqPayment;
  order: SqOrder | null;
  /** Every payment on the same order (amount and status), to split the order's lines. */
  orderPayments: { id: string; created_at: string; status: string; amount: number }[];
  refunds: SqRefund[];
  /** Catalog item for each variation sold: its parent item id and product type. */
  items: Record<string, { itemId: string; productType: string | null; name: string | null }>;
  /** Which gift card each gift card sale line loaded and which card paid, by card id and the last four of its number. */
  giftCards?: { lines?: Record<string, GiftCardRef>; tender?: GiftCardRef };
}

export interface GiftCardRef { id: string; last4: string | null }

/** Gift card activity: only the card, the kind and what it points at. Never the full card number or balances. */
export interface SqGiftCardActivity {
  id: string;
  type: string; // ACTIVATE | LOAD | REDEEM | ...
  gift_card_id: string;
  last4: string | null;
  order_id?: string;
  line_item_uid?: string;
  payment_id?: string;
}

export interface SqPayout {
  id: string;
  status: string; // SENT | FAILED | PAID
  created_at: string;
  arrival_date?: string;
  amount_money: Money;
}

export interface SqPayoutEntry {
  id: string;
  type: string;
  gross_amount_money?: Money;
  net_amount_money?: Money;
  type_charge_details?: { payment_id?: string };
  type_refund_details?: { payment_id?: string; refund_id?: string };
}

export interface PayoutBundle {
  kind: "payout";
  payout: SqPayout;
  entries: SqPayoutEntry[];
}

const amt = (m: Money | undefined) => m?.amount ?? 0;
const clean = (s: string | undefined) => (s ? maskDigits(s).slice(0, 120) : undefined);

export function sanitizePayment(p: Record<string, any>): SqPayment {
  return {
    id: p.id, created_at: p.created_at, status: p.status, source_type: p.source_type,
    amount_money: p.amount_money, tip_money: p.tip_money, total_money: p.total_money,
    processing_fee: (p.processing_fee ?? []).map((f: any) => ({ type: f.type, amount_money: f.amount_money })),
    card_details: p.card_details?.card ? { card: { card_brand: p.card_details.card.card_brand, last_4: p.card_details.card.last_4 } } : undefined,
    external_details: p.external_details ? { type: p.external_details.type } : undefined,
    order_id: p.order_id, location_id: p.location_id, refund_ids: p.refund_ids,
  };
}

export function sanitizeRefund(r: Record<string, any>): SqRefund {
  return {
    id: r.id, status: r.status, created_at: r.created_at, amount_money: r.amount_money, payment_id: r.payment_id,
    order_id: r.order_id, processing_fee: (r.processing_fee ?? []).map((f: any) => ({ type: f.type, amount_money: f.amount_money })),
  };
}

export function sanitizeOrder(o: Record<string, any>): SqOrder {
  return {
    id: o.id, state: o.state,
    line_items: (o.line_items ?? []).map((l: any) => ({
      uid: l.uid, name: clean(l.name), quantity: l.quantity, item_type: l.item_type, catalog_object_id: l.catalog_object_id,
      gross_sales_money: l.gross_sales_money, total_discount_money: l.total_discount_money, total_tax_money: l.total_tax_money,
    })),
    discounts: (o.discounts ?? []).map((d: any) => ({ uid: d.uid, name: clean(d.name), applied_money: d.applied_money })),
    service_charges: (o.service_charges ?? []).map((s: any) => ({ uid: s.uid, name: clean(s.name), applied_money: s.applied_money })),
    total_money: o.total_money, total_tax_money: o.total_tax_money, total_discount_money: o.total_discount_money,
    total_tip_money: o.total_tip_money, total_service_charge_money: o.total_service_charge_money,
  };
}

export function sanitizePayout(p: Record<string, any>): SqPayout {
  return { id: p.id, status: p.status, created_at: p.created_at, arrival_date: p.arrival_date, amount_money: p.amount_money };
}

export function sanitizeEntry(e: Record<string, any>): SqPayoutEntry {
  return {
    id: e.id, type: e.type, gross_amount_money: e.gross_amount_money, net_amount_money: e.net_amount_money,
    type_charge_details: e.type_charge_details ? { payment_id: e.type_charge_details.payment_id } : undefined,
    type_refund_details: e.type_refund_details
      ? { payment_id: e.type_refund_details.payment_id, refund_id: e.type_refund_details.refund_id }
      : undefined,
  };
}

export function sanitizeActivity(a: Record<string, any>): SqGiftCardActivity {
  const gan = typeof a.gift_card_gan === "string" ? a.gift_card_gan.replace(/\D/g, "") : "";
  const d = a.activate_activity_details ?? a.load_activity_details ?? {};
  return {
    id: a.id, type: a.type, gift_card_id: a.gift_card_id, last4: gan.length >= 4 ? gan.slice(-4) : null,
    order_id: d.order_id, line_item_uid: d.line_item_uid, payment_id: a.redeem_activity_details?.payment_id,
  };
}

/** Indexes gift card activity: the card each sold line loaded, and the card each gift card payment spent. */
export function giftCardLinks(activities: SqGiftCardActivity[]) {
  const byLine = new Map<string, GiftCardRef>();
  const byPayment = new Map<string, GiftCardRef>();
  for (const a of activities) {
    if (!a.gift_card_id) continue;
    const ref = { id: a.gift_card_id, last4: a.last4 };
    if ((a.type === "ACTIVATE" || a.type === "LOAD") && a.order_id && a.line_item_uid) byLine.set(`${a.order_id}:${a.line_item_uid}`, ref);
    if (a.type === "REDEEM" && a.payment_id) byPayment.set(a.payment_id, ref);
  }
  return {
    forPayment(paymentId: string, order: SqOrder | null): PaymentBundle["giftCards"] | undefined {
      const lines: Record<string, GiftCardRef> = {};
      for (const li of order?.line_items ?? []) {
        const ref = li.item_type === "GIFT_CARD" ? byLine.get(`${order!.id}:${li.uid}`) : undefined;
        if (ref) lines[li.uid] = ref;
      }
      const tender = byPayment.get(paymentId);
      if (!tender && Object.keys(lines).length === 0) return undefined;
      return { ...(Object.keys(lines).length ? { lines } : {}), ...(tender ? { tender } : {}) };
    },
  };
}

// ---------------------------------------------------------------------------

export interface Settings {
  /** Catalog item ids sold as retail products. Everything else not a gift card is a service. */
  productItemIds?: string[];
  /** Ledger account the processor deposits into. */
  depositAccountId?: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const isLive = (status: string) => status !== "FAILED" && status !== "CANCELED";

function tenderOf(p: SqPayment): { tender: Tender; cardBrand?: string; cardLastFour?: string } {
  const brand = p.card_details?.card?.card_brand;
  const last4 = p.card_details?.card?.last_4;
  const card = {
    cardBrand: brand && /^[A-Z_]{2,20}$/.test(brand) ? brand.toLowerCase() : undefined,
    cardLastFour: last4 && /^\d{4}$/.test(last4) ? last4 : undefined,
  };
  switch (p.source_type) {
    case "CARD":
      return brand === "SQUARE_GIFT_CARD" ? { tender: "gift_card" } : { tender: "card", ...card };
    case "WALLET":
      return { tender: "card" };
    case "CASH":
      return { tender: "cash" };
    case "BANK_ACCOUNT":
      return { tender: "transfer" };
    case "EXTERNAL":
      return p.external_details?.type === "CHECK"
        ? { tender: "check" }
        : p.external_details?.type === "BANK_TRANSFER"
          ? { tender: "transfer" }
          : { tender: "other" };
    default:
      return { tender: "other" };
  }
}

type Line = PaymentDraft["lines"][number];

/** The order's lines before tips, which should add up to what its payments charged before tips. */
function orderLines(order: SqOrder, b: PaymentBundle, settings: Settings): Line[] {
  const products = new Set(settings.productItemIds ?? []);
  const lines: Line[] = [];
  for (const li of order.line_items ?? []) {
    const item = li.catalog_object_id ? b.items[li.catalog_object_id] : undefined;
    const kind: Line["kind"] =
      li.item_type === "GIFT_CARD" ? "gift_card_sale" : item && products.has(item.itemId) ? "product" : "service";
    // Taxable when the platform charged tax on the item. Gift card sales are never taxed.
    const taxable = kind === "gift_card_sale" || !li.total_tax_money ? undefined : amt(li.total_tax_money) > 0;
    lines.push({ key: `li:${li.uid}`, kind, amountMinor: amt(li.gross_sales_money), quantity: 1, ...(taxable === undefined ? {} : { taxable }) });
  }
  for (const sc of order.service_charges ?? []) {
    lines.push({ key: `sc:${sc.uid}`, kind: "service", amountMinor: amt(sc.applied_money), quantity: 1 });
  }
  const discounts = order.discounts ?? [];
  if (discounts.length) {
    for (const d of discounts) lines.push({ key: `disc:${d.uid}`, kind: "discount", amountMinor: -amt(d.applied_money), quantity: 1 });
  } else if (amt(order.total_discount_money) > 0) {
    lines.push({ key: "disc", kind: "discount", amountMinor: -amt(order.total_discount_money), quantity: 1 });
  }
  if (amt(order.total_tax_money) > 0) lines.push({ key: "tax", kind: "sales_tax", amountMinor: amt(order.total_tax_money), quantity: 1 });
  return lines;
}

/** This payment's share of the order's lines. Null when the order and its payments don't agree. */
function shareOfOrder(lines: Line[], b: PaymentBundle): Line[] | null {
  const base = lines.reduce((s, l) => s + l.amountMinor, 0);
  const me = b.payment;
  const set = isLive(me.status)
    ? b.orderPayments.filter((p) => isLive(p.status)).sort((x, y) => x.created_at.localeCompare(y.created_at) || x.id.localeCompare(y.id))
    : [{ id: me.id, created_at: me.created_at, status: me.status, amount: amt(me.amount_money) }];
  if (!set.some((p) => p.id === me.id)) return null;
  const paid = set.reduce((s, p) => s + p.amount, 0);
  if (base === 0 || (isLive(me.status) && paid !== base)) return null;
  let remaining = lines.map((l) => l.amountMinor);
  for (let i = 0; i < set.length; i++) {
    const cur = set[i]!;
    const last = i === set.length - 1;
    const remainingTotal = remaining.reduce((s, v) => s + v, 0);
    const part = last && isLive(me.status) ? remaining : remainingTotal === 0 ? remaining.map(() => 0) : allocate(remaining, cur.amount);
    if (cur.id === me.id) return lines.map((l, j) => ({ ...l, amountMinor: part[j]! }));
    remaining = remaining.map((v, j) => v - part[j]!);
  }
  return null;
}

/** Drops zero lines, and discount shares that rounded to zero or above. */
const keepLine = (l: Line) => (l.kind === "discount" ? l.amountMinor < 0 : l.amountMinor > 0);

function feeTotal(fees: { amount_money: Money }[] | undefined) {
  return (fees ?? []).reduce((s, f) => s + amt(f.amount_money), 0);
}

export function normalizePayment(b: PaymentBundle, ctx: BusinessContext & { connection: Connection }): CanonicalRecord[] {
  const p = b.payment;
  const settings = ctx.connection.settings as Settings;
  const tip = amt(p.tip_money);
  const base = amt(p.amount_money);
  const gross = base + tip;
  if (gross <= 0) return [];
  const notes: string[] = [];

  let lines: Line[];
  if (b.order) {
    const share = shareOfOrder(orderLines(b.order, b, settings), b);
    if (share) lines = share.filter(keepLine);
    else {
      lines = [{ key: "sale", kind: "service", amountMinor: base, quantity: 1 }];
      notes.push("The sale's items don't add up to what was charged, so it was recorded as one service line. Check the lines.");
    }
  } else {
    lines = [{ key: "sale", kind: "service", amountMinor: base, quantity: 1 }];
  }
  if (tip > 0) lines.push({ key: "tip", kind: "tip", amountMinor: tip, quantity: 1 });
  if (lines.length === 0) lines = [{ key: "sale", kind: "service", amountMinor: base, quantity: 1 }];

  // Gift cards named by the source: a record for each card, then the sale lines and tender point at it.
  const cardRecords = new Map<string, GiftCardDraft>();
  const cardRef = (c: GiftCardRef) => {
    const externalId = `giftcard:${c.id}`;
    cardRecords.set(externalId, { type: "gift_card", externalId, reference: c.last4 ? `Square card ending ${c.last4}` : "Square gift card" });
    return externalId;
  };
  for (const l of lines) {
    const c = l.kind === "gift_card_sale" && l.key.startsWith("li:") ? b.giftCards?.lines?.[l.key.slice(3)] : undefined;
    if (c) l.giftCardRef = cardRef(c);
  }
  const tender = tenderOf(p);
  const spentCard = tender.tender === "gift_card" && b.giftCards?.tender ? cardRef(b.giftCards.tender) : undefined;

  const status: PaymentDraft["status"] =
    p.status === "COMPLETED" ? "completed" : p.status === "FAILED" || p.status === "CANCELED" ? "failed" : "pending";
  const payment: PaymentDraft = {
    type: "payment",
    externalId: p.id,
    occurredAt: new Date(p.created_at).toISOString(),
    status,
    grossMinor: gross,
    lines,
    tenders: [{ key: "1", ...tender, amountMinor: gross, ...(spentCard ? { giftCardRef: spentCard } : {}) }],
    review: notes[0],
  };
  const out: CanonicalRecord[] = [...cardRecords.values(), payment];
  if (status === "failed") return out;

  const fee = feeTotal(p.processing_fee);
  if (fee !== 0) {
    out.push({ type: "fee", externalId: `fee:${p.id}`, occurredAt: payment.occurredAt, paymentRef: p.id, amountMinor: fee } satisfies FeeDraft);
  }

  const sorted = [...b.refunds].sort((x, y) => x.created_at.localeCompare(y.created_at) || x.id.localeCompare(y.id));
  for (const r of sorted) {
    if (r.status !== "COMPLETED" && r.status !== "PENDING") continue;
    const amount = amt(r.amount_money);
    if (amount <= 0) continue;
    const full = amount === gross;
    const parts = full ? lines.map((l) => l.amountMinor) : allocate(lines.map((l) => l.amountMinor), amount);
    const refundLines = lines
      .map((l, i) => ({ key: l.key, paymentLineKey: l.key, amountMinor: parts[i]! }))
      .filter((l) => l.amountMinor !== 0);
    const refund: RefundDraft = {
      type: "refund",
      externalId: r.id,
      paymentRef: p.id,
      occurredAt: new Date(r.created_at).toISOString(),
      amountMinor: amount,
      tender: tenderOf(p).tender,
      lines: refundLines,
      review: full
        ? undefined
        : `Partial refund of ${formatMoney(amount, ctx.currency)}, split across the sale's lines in proportion. Check which items it was for.`,
    };
    out.push(refund);
    const returned = feeTotal(r.processing_fee);
    if (returned !== 0) {
      out.push({ type: "fee", externalId: `fee:${r.id}`, occurredAt: refund.occurredAt, paymentRef: p.id, amountMinor: returned } satisfies FeeDraft);
    }
  }
  return out;
}

export function normalizePayout(b: PayoutBundle, ctx: BusinessContext & { connection: Connection }): CanonicalRecord[] {
  const settings = ctx.connection.settings as Settings;
  const net = amt(b.payout.amount_money);
  let fees = 0;
  let refunds = 0;
  let charges = 0;
  const itemRefs = { payments: [] as string[], refunds: [] as string[], fees: [] as string[] };
  for (const e of b.entries) {
    const g = amt(e.gross_amount_money);
    const fee = g - amt(e.net_amount_money);
    fees += fee;
    if (e.type === "CHARGE" && e.type_charge_details?.payment_id) {
      charges += g;
      itemRefs.payments.push(e.type_charge_details.payment_id);
      if (fee !== 0) itemRefs.fees.push(`fee:${e.type_charge_details.payment_id}`);
    } else if (e.type === "REFUND" && e.type_refund_details?.refund_id) {
      refunds += -g;
      itemRefs.refunds.push(e.type_refund_details.refund_id);
      if (fee !== 0) itemRefs.fees.push(`fee:${e.type_refund_details.refund_id}`);
    }
  }
  const notes: string[] = [];
  if (fees < 0 || refunds < 0) {
    notes.push("The deposit's fees or refunds came out negative. Check it against the processor's statement.");
    fees = Math.max(fees, 0);
    refunds = Math.max(refunds, 0);
  }
  const gross = net + fees + refunds;
  if (gross !== charges)
    notes.push(`Includes ${formatMoney(gross - charges, ctx.currency)} of adjustments, holds or other entries that aren't sales. Check what they are.`);
  const status: PayoutDraft["status"] = b.payout.status === "PAID" ? "paid" : b.payout.status === "FAILED" ? "failed" : "in_transit";
  return [
    {
      type: "payout",
      externalId: b.payout.id,
      arrivalOn: b.payout.arrival_date ?? b.payout.created_at.slice(0, 10),
      status,
      grossMinor: gross,
      feesMinor: fees,
      refundsMinor: refunds,
      netMinor: net,
      destinationAccountId: settings.depositAccountId && UUID.test(settings.depositAccountId) ? settings.depositAccountId : undefined,
      itemRefs: { payments: [...new Set(itemRefs.payments)], refunds: [...new Set(itemRefs.refunds)], fees: [...new Set(itemRefs.fees)] },
      review: notes[0],
    },
  ];
}
