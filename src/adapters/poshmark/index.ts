// Poshmark: the My Sales Report (Account Info, My Sales Report; Poshmark
// emails a link to a .csv). One row per listing sold; a bundle's listings
// share an order id.
//
// Poshmark keeps the sales tax it collects, so the report's Order Price is
// the seller's sale. What Poshmark took is read from the row: the order price
// less the seller shipping discount, the Texas tax on seller fees and the net
// earnings. Poshmark pays out only when the seller asks (a "redemption"),
// and the report doesn't list those, so a redemption reaching the bank is a
// transfer from the Poshmark balance.

import { AdapterInputError, type UploadedFile } from "@/core/adapter";
import { cell, clip, dateOf, marketplaceAdapter, money, readTable, type MarketEvent, type MarketFee } from "../marketplace/shared";

const LABEL = "Poshmark";

export function readPoshmark(file: UploadedFile, currency: string): MarketEvent[] {
  const t = readTable(file, ["orderid", "orderprice", "netearnings"],
    "isn't a Poshmark sales report. In Poshmark, open Account Info, then My Sales Report, and bring in the .csv it emails you.");
  const c = {
    id: t.col("Order ID"), date: t.col("Order Date", "Sold Date", "Order Created Date"), title: t.col("Listing Title", "Title"),
    sku: t.col("SKU", "Listing SKU", "Item SKU"), price: t.col("Order Price"), ship: t.col("Seller Shipping Discount"),
    txTax: t.col("Texas Seller Fee Tax"), net: t.col("Net Earnings"),
  };
  if (c.date < 0) throw new AdapterInputError(`${file.name} has no order date column.`);
  const seen = new Map<string, number>();
  const out: MarketEvent[] = [];
  t.rows.forEach((r, i) => {
    const order = cell(r, c.id);
    if (!order) return;
    const m = (col: number) => money(file, t, i, cell(r, col), currency);
    const price = m(c.price);
    if (price <= 0) return;
    const shipDiscount = Math.abs(m(c.ship));
    const txTax = Math.abs(m(c.txTax));
    const fee = price - shipDiscount - txTax - m(c.net);
    // Each listing in a bundle is its own sale, numbered in the order the report lists them.
    const n = (seen.get(order) ?? 0) + 1;
    seen.set(order, n);
    out.push({
      version: 1, kind: "order", id: `${order}:${n}`.slice(0, 120), on: dateOf(file, t, i, cell(r, c.date)),
      title: clip(cell(r, c.title), 200), sku: clip(cell(r, c.sku), 80),
      itemMinor: price, shippingMinor: 0, taxMinor: 0,
      fees: ([
        { kind: "marketplace", label: "Poshmark fee", amount: fee },
        { kind: "shipping_label", label: "Shipping discount you paid", amount: shipDiscount },
        { kind: "marketplace", label: "Texas tax on seller fees", amount: txTax },
      ] satisfies MarketFee[]).filter((f) => f.amount !== 0),
    });
  });
  return out;
}

export const poshmarkAdapter = marketplaceAdapter({
  key: "poshmark",
  label: LABEL,
  docsPage: "poshmark",
  description: "Import the My Sales Report: each sale, the fee Poshmark kept and any shipping discount you paid.",
  howToDownload:
    "In the Poshmark app or website, open Account Info, then My Sales Report, and pick the dates. Poshmark emails you a link to a .csv. " +
    "Bring it in as it is. Reports that overlap are fine: a sale is never counted twice.",
  read: readPoshmark,
});
