// Missing receipts: expenses in the period with no receipt attached, at or
// above the threshold the owner set. Which expenses need a receipt is a tax
// rule, so the threshold is the owner's (or preparer's) number; with none set,
// every expense without a receipt is listed. Expenses whose every line is in a
// category kept off the P&L (transfers, owner draws, loan principal) are left
// out, since they are not business expenses.
//
// Must run inside a transaction with the user's RLS context set.

import type pg from "pg";
import type { DateRange } from "./pnl";

export interface MissingReceipt {
  expenseId: string;
  date: string;
  vendor: string | null;
  memo: string | null;
  categories: string[];
  amountMinor: number;
}

export interface MissingReceiptsReport {
  from: string;
  to: string;
  currency: string;
  /** Null = not set; every expense without a receipt is listed. */
  thresholdMinor: number | null;
  /** The owner chose "Ask my preparer" for the threshold. */
  askPreparer: boolean;
  items: MissingReceipt[];
  totalMinor: number;
  /** Expenses in the period that count (at or over the threshold), with or without a receipt. */
  consideredCount: number;
}

export async function missingReceipts(db: pg.ClientBase, businessId: string, range: DateRange): Promise<MissingReceiptsReport> {
  const s = (
    await db.query(
      `SELECT t.missing_receipt_threshold_minor AS threshold, t.ask_preparer, b.currency
         FROM business_tax_settings t JOIN businesses b ON b.id = t.business_id WHERE t.business_id = $1`,
      [businessId],
    )
  ).rows[0];
  if (!s) throw new Error("Business not found");
  const threshold = s.threshold === null ? null : Number(s.threshold);

  const { rows } = await db.query(
    `WITH counted AS (
       SELECT e.id, e.incurred_on, e.amount_minor, e.memo, e.created_at, pa.display_name AS vendor,
              (SELECT array_agg(DISTINCT coalesce(c.name, 'Uncategorized') ORDER BY coalesce(c.name, 'Uncategorized'))
                 FROM effective_expense_lines l LEFT JOIN categories c ON c.id = l.category_id
                WHERE l.expense_id = e.id) AS categories,
              EXISTS (SELECT 1 FROM receipts r WHERE r.expense_id = e.id AND r.voided_at IS NULL) AS has_receipt
         FROM expenses e
         LEFT JOIN parties pa ON pa.id = e.vendor_party_id
        WHERE e.business_id = $1 AND e.voided_at IS NULL
          AND e.incurred_on >= $2::date AND e.incurred_on < $3::date
          AND ($4::bigint IS NULL OR e.amount_minor >= $4::bigint)
          -- At least one line on the P&L or not yet categorized.
          AND EXISTS (SELECT 1 FROM effective_expense_lines l LEFT JOIN categories c ON c.id = l.category_id
                       WHERE l.expense_id = e.id AND (c.id IS NULL OR c.on_pnl))
     )
     SELECT id, to_char(incurred_on, 'YYYY-MM-DD') AS date, amount_minor::bigint AS amount, memo, vendor, categories, has_receipt
       FROM counted ORDER BY incurred_on, created_at`,
    [businessId, range.from, range.to, threshold],
  );

  const items = rows
    .filter((r) => !r.has_receipt)
    .map((r): MissingReceipt => ({
      expenseId: r.id, date: r.date, vendor: r.vendor, memo: r.memo, categories: r.categories ?? [], amountMinor: Number(r.amount),
    }));
  return {
    from: range.from,
    to: range.to,
    currency: s.currency,
    thresholdMinor: threshold,
    askPreparer: s.ask_preparer.includes("receipt_threshold"),
    items,
    totalMinor: items.reduce((t, i) => t + i.amountMinor, 0),
    consideredCount: rows.length,
  };
}
