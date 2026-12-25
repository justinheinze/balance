// Practitioners and contractors: who did the work, what they earned the
// business, the tips owed to them, contractor payments and room rent.
//
// How each one is paid (employee, contractor, room renter) and whether a W-9
// is on file are the business's own settings. Whether a classification is
// right, and who needs a 1099-NEC, are questions for the preparer: nothing
// here decides them. two pans stores "W-9 on file" as yes or no, never a tax
// ID number.
//
// Contractor payments and tip payouts are ordinary expenses that name the
// practitioner as the payee. A payout in the "Tips owed to practitioners"
// category pays down their tips; anything else paid to them is a payment
// for their work.

import type pg from "pg";
import type { DateRange } from "./reports/pnl";
import { atOnce } from "./ahead";

export type PayArrangement = "employee" | "contractor" | "room_renter";
export const PAY_ARRANGEMENTS: { value: PayArrangement; label: string; hint: string }[] = [
  { value: "employee", label: "Employee", hint: "Paid through payroll." },
  { value: "contractor", label: "Independent contractor", hint: "Paid per session or per month, no payroll." },
  { value: "room_renter", label: "Rents a room", hint: "Pays you rent and keeps their own clients' payments." },
];

/** The arrangements, worded for the business ("Rents a chair" for a salon). */
export function payArrangements(t: { space: string }): typeof PAY_ARRANGEMENTS {
  const rents = `Rents a ${t.space}`.replace(/ a (studio time|space)$/, " $1");
  return PAY_ARRANGEMENTS.map((a) => (a.value === "room_renter" ? { ...a, label: rents } : a));
}

export interface PractitionerRow {
  id: string | null; // null: tips with no practitioner named
  name: string;
  arrangement: PayArrangement | null;
  contractor: boolean;
  w9OnFile: boolean;
  /** Services they performed, after refunds. */
  servicesMinor: number;
  tipsCollectedMinor: number;
  tipsPaidMinor: number;
  /** All tips collected less all paid out, up to the end of the period. */
  tipsOwedMinor: number;
  /** Paid to them for their work (expenses outside the tips category). */
  paidMinor: number;
  roomRentMinor: number;
}

export interface PractitionerSummary {
  currency: string;
  rows: PractitionerRow[];
  totals: Omit<PractitionerRow, "id" | "name" | "arrangement" | "contractor" | "w9OnFile">;
}

async function context(db: pg.ClientBase, businessId: string) {
  const r = (await db.query(
    `SELECT b.time_zone, b.currency,
            (SELECT id FROM categories WHERE business_id = b.id AND template_key = 'liab_tips') AS tips_category
       FROM businesses b WHERE b.id = $1`,
    [businessId],
  )).rows[0];
  if (!r) throw new Error("Business not found");
  return { tz: r.time_zone as string, currency: r.currency as string, tipsCategory: (r.tips_category as string | null) ?? null };
}

/**
 * Per practitioner: services, tips and room rent in the period (by payment
 * date, less refunds by refund date), what was paid to them (by expense date),
 * and tips still owed at the end of the period.
 */
export async function practitionerSummary(db: pg.ClientBase, businessId: string, range: DateRange): Promise<PractitionerSummary> {
  const c = await context(db, businessId);
  // Payment lines and their refunds, signed, by practitioner and kind.
  // The three lists don't wait on each other.
  const [lines, paid, people] = await atOnce(db, [
    () => db.query(
      `WITH moves AS (
         SELECT l.practitioner_party_id AS who, l.kind::text AS kind, l.amount_minor::bigint AS amt, l.occurred_at AS at
           FROM effective_payment_lines l
          WHERE l.business_id = $1 AND l.status = 'completed' AND l.kind IN ('service', 'tip', 'room_rent')
         UNION ALL
         SELECT l.practitioner_party_id, l.kind::text, -rl.amount_minor::bigint, r.occurred_at
           FROM refund_lines rl JOIN refunds r ON r.id = rl.refund_id AND r.voided_at IS NULL
           JOIN effective_payment_lines l ON l.id = rl.payment_line_id
          WHERE r.business_id = $1 AND rl.voided_at IS NULL AND l.kind IN ('service', 'tip', 'room_rent')
       )
       SELECT who, kind,
              coalesce(sum(amt) FILTER (WHERE at >= ($2::date::timestamp AT TIME ZONE $4) AND at < ($3::date::timestamp AT TIME ZONE $4)), 0)::bigint AS in_period,
              coalesce(sum(amt) FILTER (WHERE at < ($3::date::timestamp AT TIME ZONE $4)), 0)::bigint AS to_end
         FROM moves
        GROUP BY who, kind`,
      [businessId, range.from, range.to, c.tz],
    ),
    // Expenses that name a practitioner as the payee, split into tips paid out and everything else.
    () => db.query(
      `SELECT coalesce((app.override_value('expenses', x.id, 'vendor_party_id') #>> '{}')::uuid, x.vendor_party_id) AS who,
              e.category_id IS NOT DISTINCT FROM $4::uuid AS tips,
              coalesce(sum(e.amount_minor) FILTER (WHERE e.incurred_on >= $2::date AND e.incurred_on < $3::date), 0)::bigint AS in_period,
              coalesce(sum(e.amount_minor) FILTER (WHERE e.incurred_on < $3::date), 0)::bigint AS to_end
         FROM effective_expense_lines e JOIN expenses x ON x.id = e.expense_id
        WHERE e.business_id = $1
        GROUP BY 1, 2`,
      [businessId, range.from, range.to, c.tipsCategory],
    ),
    () => db.query(
      `SELECT id, display_name, pay_arrangement, is_1099_contractor, w9_on_file FROM parties
        WHERE business_id = $1 AND type = 'practitioner' AND voided_at IS NULL ORDER BY lower(display_name)`,
      [businessId],
    ),
  ]);

  const blank = (id: string | null, name: string): PractitionerRow => ({
    id, name, arrangement: null, contractor: false, w9OnFile: false,
    servicesMinor: 0, tipsCollectedMinor: 0, tipsPaidMinor: 0, tipsOwedMinor: 0, paidMinor: 0, roomRentMinor: 0,
  });
  const rows = new Map<string, PractitionerRow>();
  for (const r of people.rows) {
    rows.set(r.id, { ...blank(r.id, r.display_name), arrangement: r.pay_arrangement, contractor: r.is_1099_contractor, w9OnFile: r.w9_on_file });
  }
  const unassigned = blank(null, "No practitioner named");
  const row = (who: string | null) => (who ? rows.get(who) : unassigned);
  for (const r of lines.rows) {
    const x = row(r.who);
    if (!x) continue; // a payee that isn't a practitioner
    const inPeriod = Number(r.in_period), toEnd = Number(r.to_end);
    if (r.kind === "service") x.servicesMinor += inPeriod;
    else if (r.kind === "room_rent") x.roomRentMinor += inPeriod;
    else { x.tipsCollectedMinor += inPeriod; x.tipsOwedMinor += toEnd; }
  }
  for (const r of paid.rows) {
    const x = r.who ? rows.get(r.who) : undefined;
    if (!x) continue;
    if (r.tips) { x.tipsPaidMinor += Number(r.in_period); x.tipsOwedMinor -= Number(r.to_end); }
    else x.paidMinor += Number(r.in_period);
  }
  const all = [...rows.values()];
  if (unassigned.servicesMinor || unassigned.tipsCollectedMinor || unassigned.tipsOwedMinor || unassigned.roomRentMinor) all.push(unassigned);
  const sum = (k: keyof PractitionerSummary["totals"]) => all.reduce((t, r) => t + r[k], 0);
  return {
    currency: c.currency,
    rows: all,
    totals: {
      servicesMinor: sum("servicesMinor"), tipsCollectedMinor: sum("tipsCollectedMinor"), tipsPaidMinor: sum("tipsPaidMinor"),
      tipsOwedMinor: sum("tipsOwedMinor"), paidMinor: sum("paidMinor"), roomRentMinor: sum("roomRentMinor"),
    },
  };
}

export interface ContractorRow {
  id: string;
  name: string;
  type: "practitioner" | "vendor";
  w9OnFile: boolean;
  /** Paid for their work in the period, tips paid out not included. */
  paidMinor: number;
  /** Of that, paid from an account set up as a credit card. */
  paidByCardMinor: number;
  tipsPaidMinor: number;
}

export interface ContractorReport {
  currency: string;
  contractors: ContractorRow[];
  /** Payees not marked as contractors with expenses in the Contract labor category. */
  unmarked: { id: string; name: string; paidMinor: number }[];
}

/**
 * Everyone marked as a contractor, with what they were paid in the period:
 * the starting point for the 1099-NEC conversation with the preparer. Card
 * payments are shown apart because how they're reported is the preparer's
 * question, not the app's.
 */
export async function contractorPayments(db: pg.ClientBase, businessId: string, range: DateRange): Promise<ContractorReport> {
  const c = await context(db, businessId);
  const { rows } = await db.query(
    `WITH lines AS (
       SELECT coalesce((app.override_value('expenses', x.id, 'vendor_party_id') #>> '{}')::uuid, x.vendor_party_id) AS who,
              e.amount_minor::bigint AS amt, e.category_id, a.type = 'credit_card' AS by_card
         FROM effective_expense_lines e JOIN expenses x ON x.id = e.expense_id
         LEFT JOIN accounts a ON a.id = x.payment_account_id
        WHERE e.business_id = $1 AND e.incurred_on >= $2::date AND e.incurred_on < $3::date
     )
     SELECT pa.id, pa.display_name, pa.type, pa.is_1099_contractor, pa.w9_on_file,
            coalesce(sum(l.amt) FILTER (WHERE l.category_id IS DISTINCT FROM $4::uuid), 0)::bigint AS paid,
            coalesce(sum(l.amt) FILTER (WHERE l.category_id IS DISTINCT FROM $4::uuid AND l.by_card), 0)::bigint AS by_card,
            coalesce(sum(l.amt) FILTER (WHERE l.category_id IS NOT DISTINCT FROM $4::uuid), 0)::bigint AS tips,
            coalesce(sum(l.amt) FILTER (WHERE cat.template_key = 'exp_contractors'), 0)::bigint AS contract_labor
       FROM parties pa
       LEFT JOIN lines l ON l.who = pa.id
       LEFT JOIN categories cat ON cat.id = l.category_id
      WHERE pa.business_id = $1 AND pa.voided_at IS NULL AND pa.type IN ('practitioner', 'vendor')
      GROUP BY pa.id
     HAVING pa.is_1099_contractor OR coalesce(sum(l.amt) FILTER (WHERE cat.template_key = 'exp_contractors'), 0) > 0
      ORDER BY lower(pa.display_name)`,
    [businessId, range.from, range.to, c.tipsCategory],
  );
  return {
    currency: c.currency,
    contractors: rows.filter((r) => r.is_1099_contractor).map((r) => ({
      id: r.id, name: r.display_name, type: r.type, w9OnFile: r.w9_on_file,
      paidMinor: Number(r.paid), paidByCardMinor: Number(r.by_card), tipsPaidMinor: Number(r.tips),
    })),
    unmarked: rows.filter((r) => !r.is_1099_contractor).map((r) => ({ id: r.id, name: r.display_name, paidMinor: Number(r.contract_labor) })),
  };
}

/** Sets how a practitioner is paid, whether they're a contractor, and whether a W-9 is on file. Owner or bookkeeper (RLS). */
export async function classifyPayee(
  db: pg.ClientBase,
  businessId: string,
  id: string,
  v: { arrangement?: PayArrangement | null; contractor: boolean; w9OnFile: boolean },
): Promise<void> {
  const r = await db.query(
    `UPDATE parties SET pay_arrangement = CASE WHEN type = 'practitioner' THEN $3::pay_arrangement END,
            is_1099_contractor = $4, w9_on_file = $5
      WHERE business_id = $1 AND id = $2 AND type IN ('practitioner', 'vendor') AND voided_at IS NULL`,
    [businessId, id, v.arrangement ?? null, v.contractor, v.w9OnFile],
  );
  if (r.rowCount === 0) throw new Error("Only an owner or bookkeeper can change this");
}

/** One practitioner or vendor, for its page. */
export async function payee(db: pg.ClientBase, businessId: string, id: string) {
  const r = (await db.query(
    `SELECT id, type, display_name AS name, pay_arrangement, is_1099_contractor, w9_on_file, source FROM parties
      WHERE business_id = $1 AND id = $2 AND type IN ('practitioner', 'vendor') AND voided_at IS NULL`,
    [businessId, id],
  )).rows[0];
  if (!r) return null;
  return {
    id: r.id as string, type: r.type as "practitioner" | "vendor", name: r.name as string,
    arrangement: r.pay_arrangement as PayArrangement | null, contractor: r.is_1099_contractor as boolean, w9OnFile: r.w9_on_file as boolean,
  };
}

/** Expenses paid to one payee in the period, newest first, for its page. */
export async function payeeExpenses(db: pg.ClientBase, businessId: string, id: string, range: DateRange) {
  const { rows } = await db.query(
    `SELECT x.id, to_char(x.incurred_on, 'YYYY-MM-DD') AS date, x.memo, sum(e.amount_minor)::bigint AS amount,
            bool_or(cat.template_key = 'liab_tips') AS tips
       FROM expenses x JOIN effective_expense_lines e ON e.expense_id = x.id
       LEFT JOIN categories cat ON cat.id = e.category_id
      WHERE x.business_id = $1 AND x.voided_at IS NULL
        AND coalesce((app.override_value('expenses', x.id, 'vendor_party_id') #>> '{}')::uuid, x.vendor_party_id) = $2
        AND x.incurred_on >= $3::date AND x.incurred_on < $4::date
      GROUP BY x.id ORDER BY x.incurred_on DESC, x.created_at DESC LIMIT 200`,
    [businessId, id, range.from, range.to],
  );
  return rows.map((r) => ({ id: r.id as string, date: r.date as string, memo: r.memo as string | null, amountMinor: Number(r.amount), tips: Boolean(r.tips) }));
}
