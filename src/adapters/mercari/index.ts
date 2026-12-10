// Mercari: the sales report (Account, Sales, Download sales report; a .csv).
// One row per item, with the price, the shipping the seller paid, Mercari's
// selling and payment processing fees and the net proceeds.
//
// A sale counts when Mercari completes it and credits the seller, so rows
// that aren't completed (or were canceled) are left out until a later report
// shows them completed. Sales tax, buyer fees and the shipping the buyer paid
// go to Mercari and never reach the seller, so they aren't recorded.

import type { UploadedFile } from "@/core/adapter";
import { cell, clip, dateOf, marketplaceAdapter, money, readTable, type MarketEvent, type MarketFee } from "../marketplace/shared";

const LABEL = "Mercari";

export function readMercari(file: UploadedFile, currency: string): MarketEvent[] {
  const t = readTable(file, ["itemid", "itemprice", "netsellerproceeds"],
    "isn't a Mercari sales report. On Mercari.com, open your account's sales, download the sales report, and bring in its .csv.");
  const c = {
    id: t.col("Item ID"), sold: t.col("Sold Date"), canceled: t.col("Canceled Date"), completed: t.col("Completed Date"), title: t.col("Item Title"),
    status: t.col("Order Status"), price: t.col("Item Price"), sellerShipping: t.col("Seller Shipping Fee"), selling: t.col("Mercari Selling Fee"),
    processing: t.col("Payment Processing Fee"), adjustment: t.col("Shipping Adjustment Fee"), net: t.col("Net Seller Proceeds"),
  };
  const out: MarketEvent[] = [];
  t.rows.forEach((r, i) => {
    const id = cell(r, c.id);
    if (!id) return;
    if (cell(r, c.canceled) || /cancel/i.test(cell(r, c.status))) return;
    const completed = cell(r, c.completed);
    if (!completed) return;
    const m = (col: number) => Math.abs(money(file, t, i, cell(r, col), currency));
    const price = m(c.price);
    if (price <= 0) return;
    const fees: MarketFee[] = [
      { kind: "marketplace", label: "Mercari selling fee", amount: m(c.selling) },
      { kind: "marketplace", label: "Mercari payment processing fee", amount: m(c.processing) },
      { kind: "shipping_label", label: "Shipping you paid", amount: m(c.sellerShipping) },
      { kind: "shipping_label", label: "Mercari shipping adjustment", amount: m(c.adjustment) },
    ].filter((f) => f.amount !== 0) as MarketFee[];
    const rest = price - fees.reduce((s, f) => s + f.amount, 0) - money(file, t, i, cell(r, c.net), currency);
    if (rest !== 0) fees.push({ kind: "marketplace", label: "Other Mercari amounts", amount: rest });
    out.push({
      version: 1, kind: "order", id: id.slice(0, 160), on: dateOf(file, t, i, completed), title: clip(cell(r, c.title), 200),
      itemMinor: price, shippingMinor: 0, taxMinor: 0, fees,
    });
  });
  return out;
}

export const mercariAdapter = marketplaceAdapter({
  key: "mercari",
  label: LABEL,
  docsPage: "mercari",
  description: "Import the sales report: each completed sale, Mercari's fees and the shipping you paid.",
  howToDownload:
    "On Mercari.com, open your account, then Sales, and download the sales report for the dates you want (a .csv). " +
    "Bring it in as it is. Sales not completed yet come in with a later report, and nothing is counted twice.",
  read: readMercari,
});
