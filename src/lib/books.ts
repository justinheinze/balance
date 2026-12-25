import { DateTime } from "luxon";
import type { JournalEntry } from "@/core/journal";

const ISO = /^\d{4}-\d{2}-\d{2}$/;

/** The record a journal entry was read from, as a link; null when it has no screen of its own. */
export function sourceHref(businessId: string, source: JournalEntry["source"]): string | null {
  const base = `/b/${businessId}`;
  switch (source.type) {
    case "payment": return `${base}/payments/${source.id}`;
    case "expense": return `${base}/expenses/${source.id}`;
    case "invoice": return `${base}/invoices/${source.id}`;
    case "redemption": return `${base}/packages/${source.id}`;
    case "item": return `${base}/items/${source.id}`;
    case "journal": return `${base}/reports/journal/${source.id}`;
    default: return null;
  }
}

/** What kind of record an entry came from, in a word or two. */
export const SOURCE_LABELS: Record<JournalEntry["source"]["type"], string> = {
  payment: "Payment", refund: "Refund", fee: "Fee", expense: "Expense", invoice: "Invoice", redemption: "Session used",
  adjustment: "Balance change", item: "Item", payout: "Deposit", journal: "Posted by hand",
};

/** The day a books screen is as of: the one in the address when it is a real date, today in the business's time zone otherwise. */
export function asOfDay(asked: string | undefined, timeZone: string): { asOf: string; today: string; label: string; yearEnd: string } {
  const today = DateTime.now().setZone(timeZone).toISODate()!;
  const asOf = asked && ISO.test(asked) && DateTime.fromISO(asked).isValid && asked >= "1990-01-01" && asked <= "2100-01-01" ? asked : today;
  return { asOf, today, label: DateTime.fromISO(asOf).toFormat("LLL d, yyyy"), yearEnd: `${Number(today.slice(0, 4)) - 1}-12-31` };
}
