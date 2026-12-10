// eBay: the transaction report from Seller Hub (Payments, Reports, Create
// report, Transaction report; a .csv). It lists every order, refund,
// shipping label, fee, charge and payout, with a few lines of notes above
// the column names.
//
// An order row gives the item subtotal, the shipping the buyer paid, the tax
// eBay collected (when the report has that column) and each fee eBay took.
// Whatever else separates the net amount from those is kept as one more fee,
// so the order always adds up to what eBay credited. Buyer names and
// addresses are in the report and are never read.

import { ebayFeed } from "./api";
import { AdapterInputError, type UploadedFile } from "@/core/adapter";
import { cell, clip, dateOf, marketplaceAdapter, money, norm, readTable, sameCurrency, type MarketEvent, type MarketFee } from "../marketplace/shared";

const LABEL = "eBay";

/** Columns that are part of an order's amounts but not fees. */
const NOT_FEES = new Set(["itemsubtotal", "shippingandhandling", "netamount", "grosstransactionamount", "ebaycollectedtax", "sellercollectedtax", "exchangerate"]);

export function readEbay(file: UploadedFile, currency: string): MarketEvent[] {
  const t = readTable(file, ["transactioncreationdate", "type", "netamount"],
    "isn't an eBay transaction report. In Seller Hub, open Payments, then Reports, create a Transaction report, and bring in its .csv.");
  const c = {
    date: t.col("Transaction creation date"), type: t.col("Type"), order: t.col("Order number"), item: t.col("Item ID"),
    txn: t.col("Transaction ID"), ref: t.col("Reference ID"), title: t.col("Item title"), sku: t.col("Custom label"),
    subtotal: t.col("Item subtotal"), shipping: t.col("Shipping and handling"), net: t.col("Net amount"), gross: t.col("Gross transaction amount"),
    tax: t.col("eBay collected tax"), payoutId: t.col("Payout ID"), payoutDate: t.col("Payout date"), currency: t.col("Payout currency", "Transaction currency"),
    description: t.col("Description"),
  };
  // Every other column with "fee" in its name is a fee eBay took from an order.
  const feeCols = t.header.map((h, i) => ({ h, i })).filter(({ h }) => h.includes("fee") && !NOT_FEES.has(h));
  const feeLabel = (i: number) => t.labels[i]!.slice(0, 80) || "eBay fee";
  const out: MarketEvent[] = [];
  const count = new Map<string, number>();
  const unique = (id: string) => {
    const n = (count.get(id) ?? 0) + 1;
    count.set(id, n);
    return (n === 1 ? id : `${id}:${n}`).slice(0, 160);
  };

  t.rows.forEach((r, i) => {
    const type = norm(cell(r, c.type));
    if (!type) return;
    sameCurrency(file, cell(r, c.currency), currency);
    const m = (col: number) => money(file, t, i, cell(r, col), currency);
    const on = dateOf(file, t, i, cell(r, c.date));
    const net = m(c.net);
    const payout = cell(r, c.payoutId) && !/^-+$/.test(cell(r, c.payoutId)) ? cell(r, c.payoutId).slice(0, 120) : undefined;
    const order = cell(r, c.order);
    const line = [order, cell(r, c.item), cell(r, c.txn)].filter((x) => x && !/^-+$/.test(x)).join(":");

    if (type === "order") {
      if (!line) throw new AdapterInputError(`${file.name}, line ${t.lineOf(i)}: an order with no order number.`);
      const item = m(c.subtotal);
      const shipping = Math.max(0, m(c.shipping));
      const tax = Math.max(0, Math.abs(m(c.tax)));
      const fees: MarketFee[] = feeCols
        .map(({ i: col }) => ({ kind: "marketplace" as const, label: feeLabel(col), amount: -m(col) }))
        .filter((f) => f.amount !== 0);
      // The fee columns are negative (taken from the order); what's left between them and the net is one more fee.
      const rest = item + shipping - fees.reduce((s, f) => s + f.amount, 0) - net;
      if (rest !== 0) fees.push({ kind: "marketplace", label: "Other eBay charges on the order", amount: rest });
      if (item + shipping + tax <= 0) return;
      out.push({
        version: 1, kind: "order", id: unique(line), on, title: clip(cell(r, c.title), 200), sku: clip(cell(r, c.sku), 80),
        itemMinor: Math.max(0, item), shippingMinor: shipping, taxMinor: tax, fees, payout,
      });
      return;
    }
    if (type === "refund") {
      if (!line) throw new AdapterInputError(`${file.name}, line ${t.lineOf(i)}: a refund with no order number.`);
      // The buyer gets the gross back; eBay returns some fees, which is why the net is smaller.
      const back = Math.abs(m(c.gross)) || Math.abs(net);
      if (back <= 0) return;
      const tax = Math.min(Math.abs(m(c.tax)), back);
      // eBay gives the tax back itself; what's left between the rest and the net is fees it returned.
      const feesBack = back - tax - Math.abs(net);
      out.push({
        version: 1, kind: "refund", id: unique(`${line}:${on}`), order: line.slice(0, 120), on, amountMinor: back, taxMinor: tax,
        fees: feesBack !== 0 ? [{ kind: "marketplace", label: "Fees eBay gave back", amount: -feesBack }] : [], payout,
      });
      return;
    }
    if (type === "payout") {
      const amount = Math.abs(net);
      if (amount <= 0) return;
      const id = payout ?? cell(r, c.ref);
      if (!id) throw new AdapterInputError(`${file.name}, line ${t.lineOf(i)}: a payout with no payout ID.`);
      out.push({ version: 1, kind: "payout", id: id.slice(0, 120), on: cell(r, c.payoutDate) ? dateOf(file, t, i, cell(r, c.payoutDate)) : on, amountMinor: amount });
      return;
    }
    if (type === "hold" || type.startsWith("reserve")) return; // money set aside, not spent
    if (net === 0) return;
    const label = type === "shippinglabel" ? "eBay shipping label" : (cell(r, c.description) || cell(r, c.type)).slice(0, 80);
    out.push({
      version: 1, kind: "charge", id: unique(`${type}:${cell(r, c.ref) || line || on}:${on}`), on,
      fee: { kind: type === "shippinglabel" ? "shipping_label" : "marketplace", label, amount: -net }, payout,
    });
  });
  return out;
}

export const ebayAdapter = marketplaceAdapter({
  key: "ebay",
  label: LABEL,
  docsPage: "ebay",
  description: "Import the transaction report: each sale, refund, fee, shipping label and payout.",
  howToDownload:
    "In Seller Hub, open Payments, then Reports. Create a Transaction report for the months you want and download the .csv. " +
    "Bring it in as it is. Reports that overlap are fine: nothing is counted twice.",
  read: readEbay,
  feed: ebayFeed({ fetch: (...a) => fetch(...a) }),
});
