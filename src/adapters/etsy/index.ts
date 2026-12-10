// Etsy: the monthly statement (Shop Manager, Finances, Monthly statements,
// Download CSV). Columns: Date, Type, Title, Info, Currency, Amount,
// Fees & Taxes, Net, Tax Details.
//
// A sale is a "Sale" row ("Payment for Order #…"); what the buyer paid is
// its Amount, and its processing fee is in Fees & Taxes. Sales tax Etsy
// collected and paid comes as a Tax row for the order, the transaction fees
// as Fee rows naming the order. Listing, advertising, subscription and label
// costs are charges of their own. A Deposit row is money sent to the bank.
// A "Payment" row is money the seller paid Etsy to cover a negative balance:
// a transfer, not a cost.

import { etsyFeed } from "./api";
import { AdapterInputError, type UploadedFile } from "@/core/adapter";
import { cell, clip, dateOf, marketplaceAdapter, money, norm, readTable, sameCurrency, type MarketEvent, type MarketFee, type MarketOrder } from "../marketplace/shared";

const LABEL = "Etsy";
const ORDER = /order\s*#?\s*(\d{4,})/i;

export function readEtsy(file: UploadedFile, currency: string): MarketEvent[] {
  const t = readTable(file, ["date", "type", "title", "amount", "net"],
    "isn't an Etsy monthly statement. In Shop Manager, open Finances, then Monthly statements, and download the month's CSV.");
  const c = { date: t.col("Date"), type: t.col("Type"), title: t.col("Title"), info: t.col("Info"), currency: t.col("Currency"),
    amount: t.col("Amount"), fees: t.col("Fees & Taxes"), net: t.col("Net") };
  const orders = new Map<string, MarketOrder>();
  const refunds = new Map<string, Extract<MarketEvent, { kind: "refund" }>>();
  const out: MarketEvent[] = [];
  const count = new Map<string, number>();
  const unique = (id: string) => {
    const n = (count.get(id) ?? 0) + 1;
    count.set(id, n);
    return (n === 1 ? id : `${id}:${n}`).slice(0, 160);
  };
  // Fees and tax rows can come before their sale in the file: gather them first.
  const later: (() => void)[] = [];

  t.rows.forEach((r, i) => {
    const type = norm(cell(r, c.type));
    if (!type) return;
    sameCurrency(file, cell(r, c.currency), currency);
    const m = (col: number) => money(file, t, i, cell(r, col), currency);
    const on = dateOf(file, t, i, cell(r, c.date));
    const title = cell(r, c.title);
    const info = cell(r, c.info);
    const order = (ORDER.exec(title) ?? ORDER.exec(info))?.[1];
    const net = m(c.net);

    if (type === "sale") {
      if (!order) throw new AdapterInputError(`${file.name}, line ${t.lineOf(i)}: a sale with no order number.`);
      const o = orders.get(order) ?? { version: 1 as const, kind: "order" as const, id: order, on, itemMinor: 0, shippingMinor: 0, taxMinor: 0, fees: [] as MarketFee[] };
      o.itemMinor += m(c.amount);
      const processing = -m(c.fees);
      if (processing !== 0) o.fees.push({ kind: "marketplace", label: "Etsy payment processing fee", amount: processing });
      orders.set(order, o);
      return;
    }
    if (type === "refund") {
      if (!order) throw new AdapterInputError(`${file.name}, line ${t.lineOf(i)}: a refund with no order number.`);
      const back = Math.abs(m(c.amount)) || Math.abs(net);
      if (back <= 0) return;
      const id = unique(`${order}:${on}`);
      const feesBack = m(c.fees);
      refunds.set(id, { version: 1, kind: "refund", id, order, on, amountMinor: back, taxMinor: 0,
        fees: feesBack !== 0 ? [{ kind: "marketplace", label: "Fees Etsy gave back", amount: -feesBack }] : [] });
      return;
    }
    if (type === "deposit") {
      // "$123.45 sent to your bank account": the amount is in the title.
      const amount = Math.abs(net) || Math.abs(m(c.amount)) || Math.abs(money(file, t, i, (/[\d,]+\.\d{2}/.exec(title) ?? [""])[0], currency));
      if (amount > 0) out.push({ version: 1, kind: "payout", id: unique(`deposit:${on}:${amount}`), on, amountMinor: amount });
      return;
    }
    if (type === "payment") return; // the seller topping up their Etsy balance
    if (net === 0) return;
    const isTax = type === "tax" || type === "vat" || type === "gst" || type.startsWith("tax");
    // Sales tax Etsy collected from the buyer of an order: never the seller's money.
    if (isTax && order && /sales\s*tax/i.test(title)) {
      later.push(() => {
        const o = orders.get(order);
        if (o) o.taxMinor += Math.max(0, -net), o.itemMinor = Math.max(0, o.itemMinor - Math.max(0, -net));
        else out.push({ version: 1, kind: "charge", id: unique(`tax:${order}:${on}`), on, fee: { kind: "marketplace", label: "Sales tax Etsy collected", amount: -net } });
      });
      return;
    }
    const label = (type === "shipping" || type === "postage" || type.includes("label") ? "Etsy shipping label" : title || cell(r, c.type)).slice(0, 80);
    const kind = type === "shipping" || type === "postage" || type.includes("label") ? "shipping_label" as const : "marketplace" as const;
    // A transaction fee that names an order is part of that sale.
    if (order && (type === "fee" || type === "transaction")) {
      later.push(() => {
        const o = orders.get(order);
        if (o) {
          o.fees.push({ kind, label, amount: -net });
          const listing = /^transaction fee:\s*(.+)$/i.exec(title)?.[1];
          if (listing && !/^shipping$/i.test(listing) && !o.title) o.title = clip(listing, 200);
        } else out.push({ version: 1, kind: "charge", id: unique(`${type}:${order}:${on}:${title}`), on, fee: { kind, label, amount: -net } });
      });
      return;
    }
    out.push({ version: 1, kind: "charge", id: unique(`${type}:${on}:${title}:${info}`), on, fee: { kind, label, amount: -net } });
  });
  for (const f of later) f();
  for (const o of orders.values()) if (o.itemMinor + o.shippingMinor + o.taxMinor > 0) out.push(o);
  out.push(...refunds.values());
  return out;
}

export const etsyAdapter = marketplaceAdapter({
  key: "etsy",
  label: LABEL,
  docsPage: "etsy",
  description: "Import the monthly statement: each sale, refund, fee, sales tax Etsy collected, and deposit.",
  howToDownload:
    "In Shop Manager, open Finances, then Monthly statements. Pick the month and choose Download CSV. " +
    "Bring in each month as it is. Bringing a month in again adds nothing.",
  read: readEtsy,
  feed: etsyFeed({ fetch: (...a) => fetch(...a) }),
});
