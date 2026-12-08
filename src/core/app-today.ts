// The home screen of a business that sells apps. A front desk takes payments
// all day; an app business mostly gets one deposit a month from each store,
// so its home shows the month so far instead of today's till: what the month
// has kept, each app's part of it, the store deposits on their way, and the
// latest sales.
//
// The month's figures are the profit and loss by app for the month to date,
// so this screen and the reports can't disagree.
//
// Must run inside a transaction with the user's RLS context set.

import type pg from "pg";
import { appsPnl, SHARED } from "./reports/apps";
import { pnlReport } from "./reports/pnl";

export interface AppTodayView {
  currency: string;
  basis: "cash" | "accrual";
  /** The calendar month in the business's time zone. */
  month: { label: string; from: string; incomeMinor: number; expensesMinor: number; netMinor: number };
  lastMonth: { label: string; netMinor: number };
  /** Each app with activity this month, largest first; shared costs last. */
  apps: { appId: string; name: string; incomeMinor: number; expensesMinor: number; netMinor: number }[];
  /** Store and reseller deposits not yet matched to a bank line. */
  onTheWay: { id: string; source: string; expectedOn: string; netMinor: number; late: boolean }[];
  onTheWayMinor: number;
  /** Store months downloaded but waiting for a file from the owner. */
  waitingMonths: number;
  recent: { id: string; day: string; title: string; amountMinor: number; soldForYou: boolean }[];
}

export async function appToday(db: pg.ClientBase, businessId: string): Promise<AppTodayView> {
  const d = (await db.query(
    `SELECT to_char(date_trunc('month', app.local_date($1, now())), 'YYYY-MM-DD') AS from,
            to_char(app.local_date($1, now()) + 1, 'YYYY-MM-DD') AS to,
            to_char(date_trunc('month', app.local_date($1, now())) - interval '1 month', 'YYYY-MM-DD') AS prev,
            to_char(app.local_date($1, now()), 'FMMonth') AS label,
            to_char(date_trunc('month', app.local_date($1, now())) - interval '1 month', 'FMMonth') AS prev_label`,
    [businessId],
  )).rows[0];
  const now = await appsPnl(db, businessId, { from: d.from, to: d.to });
  const before = await pnlReport(db, businessId, { from: d.prev, to: d.from });

  const apps = now.apps
    .filter((a) => a.totals.incomeMinor !== 0 || a.totals.expensesMinor !== 0)
    .map((a) => ({ appId: a.appId, name: a.name, ...a.totals }))
    .sort((a, b) => Number(a.appId === SHARED) - Number(b.appId === SHARED) || b.netMinor - a.netMinor);

  const onTheWay = (await db.query(
    `SELECT p.id, p.source, to_char(p.arrival_on, 'YYYY-MM-DD') AS expected_on, p.net_minor::bigint AS net,
            p.arrival_on < app.local_date($1, now()) - 7 AS late
       FROM payouts p
      WHERE p.business_id = $1 AND p.voided_at IS NULL AND p.sold_for_you AND p.net_minor > 0
        AND p.arrival_on >= app.local_date($1, now()) - 60
        AND NOT EXISTS (SELECT 1 FROM bank_transactions t WHERE t.matched_payout_id = p.id AND t.voided_at IS NULL)
      ORDER BY p.arrival_on LIMIT 12`,
    [businessId],
  )).rows.map((r) => ({ id: r.id as string, source: r.source as string, expectedOn: r.expected_on as string, netMinor: Number(r.net), late: r.late as boolean }));

  const waitingMonths = Number((await db.query(
    "SELECT count(*) AS n FROM raw_events WHERE business_id = $1 AND payload ? 'waitingFor'",
    [businessId],
  )).rows[0].n);

  const recent = (await db.query(
    `SELECT p.id, to_char(app.local_date($1, p.occurred_at), 'YYYY-MM-DD') AS day, p.gross_minor::bigint AS amount, p.sold_for_you,
            coalesce(ap.title, pa.display_name,
                     (SELECT c.name FROM payment_lines l JOIN categories c ON c.id = l.category_id
                       WHERE l.payment_id = p.id AND l.voided_at IS NULL ORDER BY l.amount_minor DESC LIMIT 1), 'Sale') AS title
       FROM payments p
       LEFT JOIN app_products ap ON ap.business_id = p.business_id AND ap.source = p.source AND ap.product_key = p.product_key
       LEFT JOIN parties pa ON pa.id = p.party_id
      WHERE p.business_id = $1 AND p.voided_at IS NULL
      ORDER BY p.occurred_at DESC, p.created_at DESC LIMIT 8`,
    [businessId],
  )).rows.map((r) => ({ id: r.id as string, day: r.day as string, title: r.title as string, amountMinor: Number(r.amount), soldForYou: r.sold_for_you as boolean }));

  return {
    currency: now.currency, basis: now.basis,
    month: { label: d.label, from: d.from, ...now.totals },
    lastMonth: { label: d.prev_label, netMinor: before.totals.netMinor },
    apps, onTheWay, onTheWayMinor: onTheWay.reduce((t, p) => t + p.netMinor, 0), waitingMonths, recent,
  };
}
