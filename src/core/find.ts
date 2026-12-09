// Finding an entry from the phone's "Go to" bar: by a client's or vendor's
// name, a few words of an expense's note, or an amount.
//
// findInBooks must run inside a transaction with the user's RLS context set.

import type pg from "pg";
import { parseAmount } from "./money";

export interface FindQuery {
  /** Lower-cased words to look for in names and notes; null when too short to search. */
  text: string | null;
  /** Set when what was typed reads as an amount, like "95", "$72.99" or "1,200". */
  amountMinor: number | null;
}

export interface FindHit {
  kind: "payment" | "expense";
  id: string;
  title: string;
  /** "Dec 3" this year, "Dec 3, 2025" otherwise. */
  date: string;
  amountMinor: number;
  currency: string;
  /** Something about the entry worth a second look, like "No receipt". */
  flag?: string;
}

/** The fewest letters worth searching for. */
export const FIND_MIN = 2;

export function parseFind(input: string, currency: string): FindQuery {
  const s = input.trim();
  let amountMinor: number | null = null;
  if (/^\$?\d[\d,]*(\.\d{1,2})?$/.test(s)) {
    try { amountMinor = Math.abs(parseAmount(s, currency)); } catch { amountMinor = null; }
  }
  return { text: s.length >= FIND_MIN ? s.toLowerCase() : null, amountMinor: amountMinor || null };
}

/** Escape what was typed so % and _ match themselves in a LIKE pattern. */
export const likePattern = (text: string) => `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

const DATE = `CASE WHEN extract(year FROM d) = extract(year FROM now() AT TIME ZONE b.time_zone) THEN to_char(d, 'Mon FMDD') ELSE to_char(d, 'Mon FMDD, YYYY') END`;

/** The newest payments and expenses that match, a few of each. */
export async function findInBooks(
  db: pg.ClientBase, businessId: string, q: FindQuery, see: { payments: boolean; expenses: boolean }, each = 6,
): Promise<FindHit[]> {
  if (!q.text && q.amountMinor === null) return [];
  const like = q.text ? likePattern(q.text) : null;
  const hits: FindHit[] = [];
  if (see.payments) {
    const { rows } = await db.query(
      `SELECT x.id, x.title, ${DATE} AS date, x.amount, x.currency, x.refunded
         FROM (SELECT p.id, p.business_id, coalesce(pa.display_name, 'Walk-in') AS title, (p.occurred_at AT TIME ZONE b.time_zone)::date AS d,
                      p.gross_minor::bigint AS amount, p.currency, p.occurred_at,
                      EXISTS (SELECT 1 FROM refunds r WHERE r.payment_id = p.id AND r.voided_at IS NULL) AS refunded
                 FROM payments p JOIN businesses b ON b.id = p.business_id LEFT JOIN parties pa ON pa.id = p.party_id
                WHERE p.business_id = $1 AND p.voided_at IS NULL
                  AND (($2::text IS NOT NULL AND lower(pa.display_name) LIKE $2) OR ($3::bigint IS NOT NULL AND p.gross_minor = $3))
                ORDER BY p.occurred_at DESC LIMIT $4) x
         JOIN businesses b ON b.id = x.business_id
        ORDER BY x.occurred_at DESC`,
      [businessId, like, q.amountMinor, each],
    );
    for (const r of rows) hits.push({ kind: "payment", id: r.id, title: r.title, date: r.date, amountMinor: Number(r.amount), currency: r.currency, flag: r.refunded ? "Refunded" : undefined });
  }
  if (see.expenses) {
    const { rows } = await db.query(
      `SELECT x.id, x.title, ${DATE} AS date, x.amount, x.currency, x.receipts
         FROM (SELECT e.id, e.business_id, coalesce(pa.display_name, nullif(e.memo, ''), 'No vendor') AS title, e.incurred_on AS d,
                      e.amount_minor::bigint AS amount, e.currency, e.created_at,
                      (SELECT count(*) FROM receipts r WHERE r.expense_id = e.id AND r.voided_at IS NULL)::int AS receipts
                 FROM expenses e LEFT JOIN parties pa ON pa.id = e.vendor_party_id
                WHERE e.business_id = $1 AND e.voided_at IS NULL
                  AND (($2::text IS NOT NULL AND (lower(pa.display_name) LIKE $2 OR lower(e.memo) LIKE $2)) OR ($3::bigint IS NOT NULL AND e.amount_minor = $3))
                ORDER BY e.incurred_on DESC, e.created_at DESC LIMIT $4) x
         JOIN businesses b ON b.id = x.business_id
        ORDER BY x.d DESC, x.created_at DESC`,
      [businessId, like, q.amountMinor, each],
    );
    for (const r of rows) hits.push({ kind: "expense", id: r.id, title: r.title, date: r.date, amountMinor: Number(r.amount), currency: r.currency, flag: r.receipts > 0 ? undefined : "No receipt" });
  }
  return hits;
}
