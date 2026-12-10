// Kindle Direct Publishing: the Payment Report (Reports, Payments; download
// the report, a spreadsheet). One row per marketplace and kind of royalty in
// each payment, with the royalty earned in the marketplace's currency, any
// tax withheld, the exchange rate and the amount paid.
//
// Royalties count on the day KDP pays them, at the amount paid. Each payment
// is a payout to the bank. Rows still pending or failed are left out, so
// bringing the report in again later adds only what has been paid since.

import { AdapterInputError, type UploadedFile } from "@/core/adapter";
import { cell, dateOf, marketplaceAdapter, money, readTable, type MarketEvent } from "../marketplace/shared";

const LABEL = "Kindle Direct Publishing";

export function readKdp(file: UploadedFile, currency: string): MarketEvent[] {
  const t = readTable(file, ["marketplace", "paymentamount", "paymentdate"],
    "isn't a KDP payment report. In KDP, open Reports, then Payments, and download the report.");
  const c = {
    number: t.col("Payment Number", "Payment ID"), marketplace: t.col("Marketplace"), status: t.col("Payment Status", "Status"),
    date: t.col("Payment Date"), period: t.col("Sales Period"), source: t.col("Source", "Royalty Type"),
    withheld: t.col("Tax Withholding"), fx: t.col("FX Rate", "Exchange Rate"), amount: t.col("Payment Amount"), payCurrency: t.col("Payment Currency"),
  };
  const out: MarketEvent[] = [];
  const payouts = new Map<string, { on: string; amount: number }>();
  const count = new Map<string, number>();
  t.rows.forEach((r, i) => {
    const status = cell(r, c.status).toLowerCase();
    if (status && status !== "paid") return;
    const rawAmount = cell(r, c.amount);
    if (!rawAmount || /pending|n\/a/i.test(rawAmount)) return;
    const shown = /^([A-Z]{3})\s/.exec(rawAmount)?.[1] ?? cell(r, c.payCurrency).toUpperCase();
    if (shown && shown !== currency)
      throw new AdapterInputError(`${file.name} pays in ${shown}, but this business keeps its books in ${currency}.`);
    const amount = money(file, t, i, rawAmount.replace(/^[A-Z]{3}\s+/, ""), currency);
    if (amount <= 0) return;
    const on = dateOf(file, t, i, cell(r, c.date));
    const marketplace = cell(r, c.marketplace) || "KDP";
    const payment = (cell(r, c.number) || `${on}:${marketplace}`).slice(0, 120);
    const fxText = cell(r, c.fx);
    const fx = /^\d+(\.\d+)?$/.test(fxText) ? Number(fxText) : 1;
    // The withholding is in the marketplace's currency: shown in the payout currency at the payment's rate.
    const withheldLocal = Math.abs(money(file, t, i, cell(r, c.withheld).replace(/^[A-Z]{3}\s+/, ""), currency));
    const title = [cell(r, c.source) || "Royalties", cell(r, c.period), marketplace].filter(Boolean).join(", ").slice(0, 200);
    const key = `${payment}:${cell(r, c.source)}:${cell(r, c.period)}`;
    const n = (count.get(key) ?? 0) + 1;
    count.set(key, n);
    out.push({
      version: 1, kind: "royalty", id: (n === 1 ? key : `${key}:${n}`).slice(0, 160), on, title, amountMinor: amount,
      withheldMinor: Math.round(withheldLocal * fx), payout: payment,
    });
    const p = payouts.get(payment) ?? { on, amount: 0 };
    p.amount += amount;
    payouts.set(payment, p);
  });
  for (const [id, p] of payouts) out.push({ version: 1, kind: "payout", id, on: p.on, amountMinor: p.amount });
  return out;
}

export const kdpAdapter = marketplaceAdapter({
  key: "kdp",
  label: LABEL,
  docsPage: "amazon-kdp",
  description: "Import the Payment Report: the royalties KDP paid you, by marketplace, and each payment to your bank.",
  howToDownload:
    "In KDP, open Reports, then Payments. Pick the sales periods you want and download the report (a spreadsheet). " +
    "Bring it in as it is. Payments still pending are left out until they're paid, and bringing it in again adds nothing twice.",
  read: readKdp,
  fileTypes: [".xlsx", ".csv"],
});
