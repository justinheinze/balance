// Reading payments back: the month's list and one payment with its lines,
// how it was paid and what has been refunded.
//
// Every function must run inside a transaction with the user's RLS context set.

import type pg from "pg";

export interface PaymentSummary {
  id: string;
  date: string; // YYYY-MM-DD in the business's time zone
  time: string; // e.g. "3:30 PM"
  client: string | null;
  grossMinor: number;
  refundedMinor: number;
}

export interface PaymentDetail extends PaymentSummary {
  currency: string;
  source: string;
  /** True when this payment was typed into the app rather than imported. */
  enteredHere: boolean;
  inDeposit: boolean;
  voided: { reason: string | null } | null;
  lines: { id: string; key: string; kind: string; amountMinor: number; refundedMinor: number; categoryId: string | null; category: string | null;
    /** Null = not recorded. */
    taxable: boolean | null; salesTaxRate: { name: string; milliPct: number } | null }[];
  tenders: { tender: string; amountMinor: number; cardLastFour: string | null }[];
  refunds: { id: string; date: string; tender: string; amountMinor: number }[];
}

const SUMMARY = `
  p.id, to_char(p.occurred_at AT TIME ZONE b.time_zone, 'YYYY-MM-DD') AS date,
  to_char(p.occurred_at AT TIME ZONE b.time_zone, 'FMHH12:MI AM') AS time,
  pa.display_name AS client, p.gross_minor::bigint AS gross,
  coalesce((SELECT sum(r.amount_minor) FROM refunds r WHERE r.payment_id = p.id AND r.voided_at IS NULL), 0)::bigint AS refunded`;

/** Payments received in one month (YYYY-MM, business time zone), newest first. Voided ones are left out. */
export async function listPayments(db: pg.ClientBase, businessId: string, month: string): Promise<PaymentSummary[]> {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new Error("month must be YYYY-MM");
  const { rows } = await db.query(
    `SELECT ${SUMMARY}
       FROM payments p JOIN businesses b ON b.id = p.business_id LEFT JOIN parties pa ON pa.id = p.party_id
      WHERE p.business_id = $1 AND p.voided_at IS NULL
        AND p.occurred_at >= (($2 || '-01')::date::timestamp AT TIME ZONE b.time_zone)
        AND p.occurred_at < ((($2 || '-01')::date + interval '1 month') AT TIME ZONE b.time_zone)
      ORDER BY p.occurred_at DESC, p.created_at DESC`,
    [businessId, month],
  );
  return rows.map((r) => ({ id: r.id, date: r.date, time: r.time, client: r.client, grossMinor: Number(r.gross), refundedMinor: Number(r.refunded) }));
}

export async function paymentDetail(db: pg.ClientBase, businessId: string, paymentId: string): Promise<PaymentDetail | null> {
  const p = (
    await db.query(
      `SELECT ${SUMMARY}, p.currency, p.source, p.voided_at, p.void_reason,
              EXISTS (SELECT 1 FROM payout_items i WHERE i.payment_id = p.id) AS in_deposit
         FROM payments p JOIN businesses b ON b.id = p.business_id LEFT JOIN parties pa ON pa.id = p.party_id
        WHERE p.id = $2 AND p.business_id = $1`,
      [businessId, paymentId],
    )
  ).rows[0];
  if (!p) return null;
  const lines = await db.query(
    `SELECT l.id, l.line_key, l.kind, l.amount_minor::bigint AS amount, c.id AS category_id, c.name AS category,
            l.taxable, str.name AS rate_name, str.rate_milli_pct,
            coalesce((SELECT sum(rl.amount_minor) FROM refund_lines rl JOIN refunds r ON r.id = rl.refund_id
                       WHERE rl.payment_line_id = l.id AND rl.voided_at IS NULL AND r.voided_at IS NULL), 0)::bigint AS refunded
       FROM payment_lines l
       LEFT JOIN categories c ON c.id = coalesce((app.override_value('payment_lines', l.id, 'category_id') #>> '{}')::uuid, l.category_id)
       LEFT JOIN sales_tax_rates str ON str.id = l.sales_tax_rate_id
      WHERE l.payment_id = $1 AND l.voided_at IS NULL
      ORDER BY length(l.line_key), l.line_key`,
    [paymentId],
  );
  const tenders = await db.query(
    "SELECT tender, amount_minor::bigint AS amount, card_last_four FROM payment_tenders WHERE payment_id = $1 AND voided_at IS NULL ORDER BY tender_key",
    [paymentId],
  );
  const refunds = await db.query(
    `SELECT r.id, to_char(app.local_date($1, r.occurred_at), 'YYYY-MM-DD') AS date, r.tender, r.amount_minor::bigint AS amount
       FROM refunds r WHERE r.payment_id = $2 AND r.voided_at IS NULL ORDER BY r.occurred_at`,
    [businessId, paymentId],
  );
  return {
    id: p.id, date: p.date, time: p.time, client: p.client, grossMinor: Number(p.gross), refundedMinor: Number(p.refunded),
    currency: p.currency, source: p.source, enteredHere: p.source === "manual", inDeposit: p.in_deposit,
    voided: p.voided_at ? { reason: p.void_reason } : null,
    lines: lines.rows.map((l) => ({
      id: l.id, key: l.line_key, kind: l.kind, amountMinor: Number(l.amount), refundedMinor: Number(l.refunded),
      categoryId: l.category_id, category: l.category, taxable: l.taxable,
      salesTaxRate: l.rate_name ? { name: l.rate_name, milliPct: Number(l.rate_milli_pct) } : null,
    })),
    tenders: tenders.rows.map((t) => ({ tender: t.tender, amountMinor: Number(t.amount), cardLastFour: t.card_last_four })),
    refunds: refunds.rows.map((r) => ({ id: r.id, date: r.date, tender: r.tender, amountMinor: Number(r.amount) })),
  };
}
