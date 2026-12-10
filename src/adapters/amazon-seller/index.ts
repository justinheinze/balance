// Amazon Seller Central: the settlement report, Flat File V2 (Reports,
// Payments, All Statements, Download Flat File V2; tab-separated). The first
// row of each settlement gives its deposit date and total; every other row is
// one amount of an order, refund or other transaction.
//
// An order's rows are added up into one sale: the item price and shipping
// (less promotions), the sales tax Amazon collected as a marketplace
// facilitator, and every fee Amazon took. Whatever else the rows hold is kept
// as one more fee, so each order adds up to what Amazon credited. Rows that
// aren't orders or refunds (subscription, storage, advertising) are charges.

import type { UploadedFile } from "@/core/adapter";
import { cell, dateOf, marketplaceAdapter, money, norm, readTable, sameCurrency, type MarketEvent, type MarketFee } from "../marketplace/shared";

const LABEL = "Amazon Seller Central";

interface Group {
  type: "order" | "refund";
  id: string;
  order: string;
  on: string;
  sku?: string;
  payout: string;
  item: number;
  shipping: number;
  tax: number;
  withheld: number;
  fees: MarketFee[];
  other: number;
}

export function readAmazonSettlement(file: UploadedFile, currency: string): MarketEvent[] {
  const t = readTable(file, ["settlementid", "transactiontype", "amounttype", "amount"],
    "isn't an Amazon settlement report. In Seller Central, open Reports, then Payments, then All Statements, and download the Flat File V2.");
  const c = {
    settlement: t.col("settlement-id"), deposit: t.col("deposit-date"), total: t.col("total-amount"), currency: t.col("currency"),
    type: t.col("transaction-type"), order: t.col("order-id"), adjustment: t.col("adjustment-id"), amountType: t.col("amount-type"),
    description: t.col("amount-description"), amount: t.col("amount"), posted: t.col("posted-date"), sku: t.col("sku"),
  };
  const out: MarketEvent[] = [];
  const groups = new Map<string, Group>();
  const charges = new Map<string, { on: string; label: string; amount: number; payout: string }>();

  t.rows.forEach((r, i) => {
    const settlement = cell(r, c.settlement);
    if (!settlement) return;
    sameCurrency(file, cell(r, c.currency), currency);
    const type = norm(cell(r, c.type));
    // The settlement's own row: its deposit.
    if (!type && cell(r, c.total)) {
      const total = money(file, t, i, cell(r, c.total), currency);
      if (total > 0) out.push({ version: 1, kind: "payout", id: settlement.slice(0, 120), on: dateOf(file, t, i, cell(r, c.deposit)), amountMinor: total });
      return;
    }
    const amount = money(file, t, i, cell(r, c.amount), currency);
    if (amount === 0) return;
    const on = dateOf(file, t, i, cell(r, c.posted));
    const amountType = norm(cell(r, c.amountType));
    const what = norm(cell(r, c.description));
    const order = cell(r, c.order);

    if ((type === "order" || type === "refund") && order) {
      const id = `${order}:${type === "refund" ? cell(r, c.adjustment) || on : ""}`.replace(/:$/, "");
      const key = `${type}:${id}`;
      const g = groups.get(key) ?? { type, id, order, on, payout: settlement.slice(0, 120), item: 0, shipping: 0, tax: 0, withheld: 0, fees: [], other: 0 } as Group;
      if (!g.sku && cell(r, c.sku)) g.sku = cell(r, c.sku).slice(0, 80);
      if (amountType === "itemprice" || amountType === "promotion") {
        if (what.includes("tax")) g.tax += amount;
        else if (what.includes("shipping")) g.shipping += amount;
        else g.item += amount;
      } else if (amountType === "itemwithheldtax") g.withheld += amount;
      else if (amountType === "itemfees") g.fees.push({ kind: what.includes("shippinglabel") ? "shipping_label" : "marketplace", label: cell(r, c.description).slice(0, 80) || "Amazon fee", amount: -amount });
      else g.other += amount;
      groups.set(key, g);
      return;
    }
    // Anything else: a cost (or credit) of selling on Amazon.
    const label = (cell(r, c.description) || cell(r, c.type) || "Amazon charge").slice(0, 80);
    const key = `${settlement}:${type}:${what}:${on}`;
    const ch = charges.get(key) ?? { on, label, amount: 0, payout: settlement.slice(0, 120) };
    ch.amount += -amount;
    charges.set(key, ch);
  });

  for (const g of groups.values()) {
    // Tax Amazon collected and withheld to pay itself cancels out; anything left over, and rows of other kinds, are kept as fees.
    const fees = [...g.fees];
    if (g.tax + g.withheld !== 0) fees.push({ kind: "marketplace", label: "Sales tax Amazon kept that doesn't match what it collected", amount: -(g.tax + g.withheld) });
    if (g.other !== 0) fees.push({ kind: "marketplace", label: `Other Amazon amounts on the ${g.type}`, amount: -g.other });
    if (g.type === "order") {
      const item = Math.max(0, g.item), shipping = Math.max(0, g.shipping), tax = Math.max(0, g.tax);
      if (item + shipping + tax <= 0) continue;
      out.push({ version: 1, kind: "order", id: g.id.slice(0, 160), on: g.on, sku: g.sku, itemMinor: item, shippingMinor: shipping, taxMinor: tax, fees, payout: g.payout });
    } else {
      const back = -(g.item + g.shipping + g.tax);
      if (back <= 0) continue;
      out.push({
        version: 1, kind: "refund", id: `${g.id}:refund`.slice(0, 160), order: g.order.slice(0, 160), on: g.on, amountMinor: back,
        taxMinor: Math.max(0, -g.tax), fees, payout: g.payout,
      });
    }
  }
  for (const [key, ch] of charges) {
    if (ch.amount === 0) continue;
    out.push({ version: 1, kind: "charge", id: key.slice(0, 160), on: ch.on, fee: { kind: "marketplace", label: ch.label, amount: ch.amount }, payout: ch.payout });
  }
  return out;
}

export const amazonSellerAdapter = marketplaceAdapter({
  key: "amazon_seller",
  label: LABEL,
  docsPage: "amazon-seller",
  description: "Import settlement reports: each order, refund, Amazon fee and charge, and the deposit to your bank.",
  howToDownload:
    "In Seller Central, open Reports, then Payments, then All Statements. For each settlement, choose Download Flat File V2 (a .txt file). " +
    "Bring them in as they are, several at once if you like. Nothing is counted twice.",
  read: readAmazonSettlement,
  fileTypes: [".txt", ".tsv", ".csv"],
});
