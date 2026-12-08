// "A business can export all of its data at any time as CSV." One file per
// kind of record, read through the same row-level security as the rest of the
// app. Voided records are included and marked, so the export is the whole
// ledger and not just what reports show. Categories are the effective ones
// (after any correction made in the app).
//
// Every function must run inside a transaction with the user's RLS context set.

import type pg from "pg";
import { minorDigits } from "./money";

export const EXPORTS = {
  payments: "Payments, one row per line (service, product, tip, sales tax…)",
  refunds: "Refunds, one row per refunded line",
  fees: "Processing fees",
  expenses: "Expenses, one row per category line",
  deposits: "Processor deposits",
  bank_lines: "Bank and card statement lines",
  categories: "Categories and their tax-line mapping",
  people: "Clients, vendors and practitioners",
  invoices: "Invoices, with what was paid and what's still owed",
} as const;
export type ExportName = keyof typeof EXPORTS;

const tz = "(SELECT time_zone FROM businesses WHERE id = $1)";
const cat = (table: string, alias: string) =>
  `(SELECT c.name FROM categories c WHERE c.id = coalesce((app.override_value('${table}', ${alias}.id, 'category_id') #>> '{}')::uuid, ${alias}.category_id))`;
const yesNo = (expr: string) => `CASE WHEN ${expr} THEN 'yes' ELSE 'no' END`;

// Columns whose name ends in _amount are minor units and are written as decimals.
const QUERIES: Record<ExportName, string> = {
  invoices: `
    SELECT i.number AS invoice, to_char(i.issued_on, 'YYYY-MM-DD') AS date, to_char(i.due_on, 'YYYY-MM-DD') AS due, pa.display_name AS client,
           i.subtotal_minor AS subtotal_amount, i.tax_minor AS sales_tax_amount, i.total_minor AS total_amount,
           coalesce((SELECT sum(x.gross_minor - coalesce((SELECT sum(r.amount_minor) FROM refunds r WHERE r.payment_id = x.id AND r.voided_at IS NULL), 0))
                       FROM invoice_payments ip JOIN payments x ON x.id = ip.payment_id
                      WHERE ip.invoice_id = i.id AND ip.voided_at IS NULL AND x.voided_at IS NULL), 0) AS paid_amount,
           coalesce(i.written_off_minor, 0) AS written_off_amount, to_char(i.written_off_on, 'YYYY-MM-DD') AS written_off_on,
           i.currency, ${yesNo("i.voided_at IS NOT NULL")} AS voided, i.void_reason
      FROM invoices i JOIN parties pa ON pa.id = i.party_id
     WHERE i.business_id = $1 AND i.issued_at IS NOT NULL ORDER BY i.issued_on, i.number`,
  payments: `
    SELECT p.id AS payment_id, to_char(p.occurred_at AT TIME ZONE ${tz}, 'YYYY-MM-DD') AS date,
           to_char(p.occurred_at AT TIME ZONE ${tz}, 'HH24:MI') AS time, pa.display_name AS client,
           l.kind AS line, ${cat("payment_lines", "l")} AS category, pr.display_name AS practitioner,
           l.amount_minor AS line_amount, p.gross_minor AS payment_total_amount,
           (SELECT string_agg(t.tender::text, ' + ' ORDER BY t.tender_key) FROM payment_tenders t WHERE t.payment_id = p.id AND t.voided_at IS NULL) AS paid_by,
           p.status, p.currency, p.source, ${yesNo("p.voided_at IS NOT NULL")} AS voided, p.void_reason
      FROM payments p JOIN payment_lines l ON l.payment_id = p.id AND l.voided_at IS NULL
      LEFT JOIN parties pa ON pa.id = p.party_id LEFT JOIN parties pr ON pr.id = l.practitioner_party_id
     WHERE p.business_id = $1 ORDER BY p.occurred_at, p.id, length(l.line_key), l.line_key`,
  refunds: `
    SELECT r.id AS refund_id, to_char(r.occurred_at AT TIME ZONE ${tz}, 'YYYY-MM-DD') AS date, r.payment_id, pa.display_name AS client,
           l.kind AS line, ${cat("payment_lines", "l")} AS category, rl.amount_minor AS line_amount, r.amount_minor AS refund_total_amount,
           r.tender AS refunded_by, r.currency, r.source, ${yesNo("r.voided_at IS NOT NULL")} AS voided
      FROM refunds r JOIN refund_lines rl ON rl.refund_id = r.id AND rl.voided_at IS NULL
      JOIN payment_lines l ON l.id = rl.payment_line_id JOIN payments p ON p.id = r.payment_id LEFT JOIN parties pa ON pa.id = p.party_id
     WHERE r.business_id = $1 ORDER BY r.occurred_at, r.id, rl.line_key`,
  fees: `
    SELECT f.id AS fee_id, to_char(f.occurred_at AT TIME ZONE ${tz}, 'YYYY-MM-DD') AS date, ${cat("fees", "f")} AS category,
           f.amount_minor AS fee_amount, f.payment_id, (SELECT p.external_id FROM payouts p WHERE p.id = f.payout_id) AS deposit_reference,
           f.currency, f.source, ${yesNo("f.voided_at IS NOT NULL")} AS voided
      FROM fees f WHERE f.business_id = $1 ORDER BY f.occurred_at, f.id`,
  expenses: `
    SELECT e.id AS expense_id, to_char(e.incurred_on, 'YYYY-MM-DD') AS date, pa.display_name AS vendor, e.memo,
           (SELECT c.name FROM categories c WHERE c.id = l.category_id) AS category, l.amount_minor AS line_amount,
           round(round(l.business_use_bps / 100.0, 2), 2) AS business_use_percent, e.amount_minor AS expense_total_amount, a.nickname AS paid_from,
           (SELECT count(*) FROM receipts r WHERE r.expense_id = e.id AND r.voided_at IS NULL) AS receipts,
           e.currency, e.source, 'no' AS voided, NULL AS void_reason
      FROM expenses e JOIN effective_expense_lines l ON l.expense_id = e.id
      LEFT JOIN parties pa ON pa.id = e.vendor_party_id LEFT JOIN accounts a ON a.id = e.payment_account_id
     WHERE e.business_id = $1
    UNION ALL
    SELECT e.id, to_char(e.incurred_on, 'YYYY-MM-DD'), pa.display_name, e.memo,
           ${cat("expense_lines", "l")}, l.amount_minor,
           round(l.business_use_bps / 100.0, 2), e.amount_minor, a.nickname,
           (SELECT count(*) FROM receipts r WHERE r.expense_id = e.id AND r.voided_at IS NULL),
           e.currency, e.source, 'yes', e.void_reason
      FROM expenses e JOIN expense_lines l ON l.expense_id = e.id AND l.voided_at IS NULL
      LEFT JOIN parties pa ON pa.id = e.vendor_party_id LEFT JOIN accounts a ON a.id = e.payment_account_id
     WHERE e.business_id = $1 AND e.voided_at IS NOT NULL
     ORDER BY 2, 1`,
  deposits: `
    SELECT p.id AS deposit_id, p.external_id AS reference, to_char(p.arrival_on, 'YYYY-MM-DD') AS arrived, p.status,
           p.gross_minor AS gross_amount, p.fees_minor AS fees_amount, p.refunds_minor AS refunds_amount, p.net_minor AS net_amount,
           a.nickname AS to_account,
           ${yesNo("EXISTS (SELECT 1 FROM bank_transactions t WHERE t.matched_payout_id = p.id AND t.voided_at IS NULL)")} AS matched_at_bank,
           p.currency, p.source, ${yesNo("p.voided_at IS NOT NULL")} AS voided
      FROM payouts p LEFT JOIN accounts a ON a.id = p.destination_account_id WHERE p.business_id = $1 ORDER BY p.arrival_on, p.id`,
  bank_lines: `
    SELECT t.id AS line_id, to_char(t.posted_on, 'YYYY-MM-DD') AS date, a.nickname AS account, t.description, t.amount_minor AS line_amount,
           CASE WHEN t.matched_payout_id IS NOT NULL THEN 'deposit' WHEN t.matched_expense_id IS NOT NULL THEN 'expense' END AS matched_to,
           coalesce(t.matched_payout_id, t.matched_expense_id) AS matched_id, t.currency, t.source, ${yesNo("t.voided_at IS NOT NULL")} AS voided
      FROM bank_transactions t JOIN accounts a ON a.id = t.account_id WHERE t.business_id = $1 ORDER BY t.posted_on, t.id`,
  categories: `
    SELECT c.name, c.type, ${yesNo("c.on_pnl")} AS on_profit_and_loss, c.tax_line_code, c.tax_line_label,
           ${yesNo("NOT c.tax_line_is_placeholder")} AS tax_line_confirmed, ${yesNo("c.archived_at IS NOT NULL")} AS archived
      FROM categories c WHERE c.business_id = $1 ORDER BY c.sort_order, c.name`,
  people: `
    SELECT pa.type, pa.display_name AS name, pa.email, pa.phone, ${yesNo("pa.is_1099_contractor")} AS contractor_1099,
           pa.pay_arrangement, ${yesNo("pa.w9_on_file")} AS w9_on_file,
           ${yesNo("pa.voided_at IS NOT NULL")} AS voided
      FROM parties pa WHERE pa.business_id = $1 ORDER BY pa.type, pa.display_name`,
};

function cell(column: string, value: unknown, digits: number): string {
  if (value === null || value === undefined) return "";
  if (column.endsWith("_amount")) {
    const n = BigInt(value as string | number);
    const abs = (n < 0n ? -n : n).toString().padStart(digits + 1, "0");
    return (n < 0n ? "-" : "") + (digits ? `${abs.slice(0, -digits)}.${abs.slice(-digits)}` : abs);
  }
  let s = String(value);
  // A spreadsheet would run text that starts like a formula; make it plain text.
  if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** One export as CSV text, with a header row. */
export async function exportCsv(db: pg.ClientBase, businessId: string, name: ExportName): Promise<string> {
  const sql = QUERIES[name];
  if (!sql) throw new Error("Unknown export");
  const currency = (await db.query("SELECT currency FROM businesses WHERE id = $1", [businessId])).rows[0]?.currency;
  if (!currency) throw new Error("Business not found");
  const res = await db.query(sql, [businessId]);
  const columns = res.fields.map((f) => f.name);
  const digits = minorDigits(currency);
  const lines = [columns.join(",")];
  for (const row of res.rows) lines.push(columns.map((c) => cell(c, row[c], digits)).join(","));
  return lines.join("\r\n") + "\r\n";
}
