// Money the business holds that isn't earned yet: gift cards, packages and
// memberships, and anything else posted to a liability category (sales tax
// collected, tips owed to practitioners).
//
// Gift cards: what was loaded (gift card sale lines, less their refunds),
// less what was spent (gift card tenders), plus money refunded back onto a
// card, plus adjustments. Card by card when the business tracks cards;
// whatever isn't linked to a card shows as "Not linked to a card".
//
// Packages: each client package's price (less refunds of its sale line), less
// the value of the sessions used, plus adjustments. Using a session earns its
// share of the price, worked out when it's recorded.
//
// Nothing here writes a balance off by itself. When unused balances can be
// written off depends on tax and state rules, so an owner or bookkeeper
// records it as an adjustment.
//
// Must run inside a transaction with the user's RLS context set.

import type pg from "pg";
import { paidAheadAt } from "./reports/pnl";
import { atOnce } from "./ahead";

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

export interface GiftCardBalance {
  /** Null = sold or spent without naming a card. */
  giftCardId: string | null;
  reference: string;
  client: string | null;
  loadedMinor: number;
  spentMinor: number;
  adjustedMinor: number;
  balanceMinor: number;
}

export interface PackageBalance {
  id: string;
  kind: "package" | "membership";
  name: string;
  client: string | null;
  clientId: string | null;
  soldOn: string;
  expiresOn: string | null;
  sessionsTotal: number;
  sessionsUsed: number;
  /** Price less refunds of the sale line. */
  priceMinor: number;
  earnedMinor: number;
  adjustedMinor: number;
  balanceMinor: number;
}

export interface CategoryBalance {
  categoryId: string;
  name: string;
  inMinor: number;
  outMinor: number;
  balanceMinor: number;
}

export interface Balances {
  /** Exclusive: balances at the start of this day (i.e. the end of the day before). */
  asOf: string;
  currency: string;
  tracking: "total" | "per_card";
  giftCards: { totalMinor: number; cards: GiftCardBalance[] };
  packages: { totalMinor: number; items: PackageBalance[] };
  /** Other liability categories: sales tax collected, tips held, and any the business added. */
  other: CategoryBalance[];
  /** Accrual only: the part of subscriptions paid for several months at once that isn't counted as income yet. */
  paidAheadMinor: number;
}

async function settings(db: pg.ClientBase, businessId: string) {
  const r = (await db.query(
    `SELECT b.time_zone, b.currency, t.gift_card_tracking FROM businesses b
       JOIN business_tax_settings t ON t.business_id = b.id WHERE b.id = $1`,
    [businessId],
  )).rows[0];
  if (!r) throw new Error("Business not found");
  return { tz: r.time_zone as string, currency: r.currency as string, tracking: r.gift_card_tracking as "total" | "per_card" };
}

/** Balances at the start of `asOf` (YYYY-MM-DD) in the business's time zone. */
export async function liabilityBalances(db: pg.ClientBase, businessId: string, asOf: string): Promise<Balances> {
  if (!ISO_DATE.test(asOf)) throw new Error("asOf must be YYYY-MM-DD");
  const s = await settings(db, businessId);
  const params = [businessId, asOf, s.tz];
  const before = (col: string) => `${col} < ($2::date::timestamp AT TIME ZONE $3)`;

  // The four balances don't wait on each other, so they're asked for together.
  // Gift cards, per card (null = not linked).
  const [gc, pk, other, paidAheadMinor] = await atOnce(db, [
    () => db.query(
    `WITH loaded AS (
       SELECT l.gift_card_id AS card, sum(l.amount_minor)::bigint AS amt
         FROM effective_payment_lines l
        WHERE l.business_id = $1 AND l.kind = 'gift_card_sale' AND l.status = 'completed' AND ${before("l.occurred_at")}
        GROUP BY 1
     ), unloaded AS (
       SELECT l.gift_card_id AS card, sum(rl.amount_minor)::bigint AS amt
         FROM refund_lines rl JOIN refunds r ON r.id = rl.refund_id AND r.voided_at IS NULL
         JOIN effective_payment_lines l ON l.id = rl.payment_line_id
        WHERE r.business_id = $1 AND rl.voided_at IS NULL AND l.kind = 'gift_card_sale' AND ${before("r.occurred_at")}
        GROUP BY 1
     ), spent AS (
       SELECT t.gift_card_id AS card, sum(t.amount_minor)::bigint AS amt
         FROM payment_tenders t JOIN payments p ON p.id = t.payment_id
        WHERE t.business_id = $1 AND t.tender = 'gift_card' AND t.voided_at IS NULL
          AND p.voided_at IS NULL AND p.status = 'completed' AND ${before("p.occurred_at")}
        GROUP BY 1
     ), refunded_to_card AS (
       SELECT NULL::uuid AS card, sum(r.amount_minor)::bigint AS amt
         FROM refunds r WHERE r.business_id = $1 AND r.voided_at IS NULL AND r.tender = 'gift_card' AND ${before("r.occurred_at")}
     ), adjusted AS (
       SELECT a.gift_card_id AS card, sum(a.amount_minor)::bigint AS amt
         FROM liability_adjustments a
        WHERE a.business_id = $1 AND a.kind = 'gift_card' AND a.voided_at IS NULL AND a.occurred_on < $2::date
        GROUP BY 1
     ), keys AS (
       SELECT card FROM loaded UNION SELECT card FROM spent UNION SELECT card FROM adjusted
       UNION SELECT card FROM unloaded UNION SELECT card FROM refunded_to_card WHERE amt IS NOT NULL
       UNION SELECT id FROM gift_cards WHERE business_id = $1 AND voided_at IS NULL AND ${before("created_at")}
     )
     SELECT k.card, g.reference, pa.display_name AS client,
            coalesce(loaded.amt, 0) - coalesce(unloaded.amt, 0) AS loaded,
            coalesce(spent.amt, 0) - coalesce(refunded_to_card.amt, 0) AS spent,
            coalesce(adjusted.amt, 0) AS adjusted
       FROM keys k
       LEFT JOIN gift_cards g ON g.id = k.card
       LEFT JOIN parties pa ON pa.id = g.party_id
       LEFT JOIN loaded ON loaded.card IS NOT DISTINCT FROM k.card
       LEFT JOIN unloaded ON unloaded.card IS NOT DISTINCT FROM k.card
       LEFT JOIN spent ON spent.card IS NOT DISTINCT FROM k.card
       LEFT JOIN refunded_to_card ON refunded_to_card.card IS NOT DISTINCT FROM k.card
       LEFT JOIN adjusted ON adjusted.card IS NOT DISTINCT FROM k.card`,
      params,
    ),
    () => packageRows(db, businessId, s.tz, asOf),
    () => categoryBalances(db, businessId, s.tz, asOf),
    () => paidAheadAt(db, businessId, asOf),
  ]);
  const cards: GiftCardBalance[] = gc.rows.map((r) => {
    const loaded = Number(r.loaded), spent = Number(r.spent), adjusted = Number(r.adjusted);
    return {
      giftCardId: r.card, reference: r.card ? r.reference : "Not linked to a card", client: r.client ?? null,
      loadedMinor: loaded, spentMinor: spent, adjustedMinor: adjusted, balanceMinor: loaded - spent + adjusted,
    };
  })
    .filter((c) => c.giftCardId !== null || c.loadedMinor !== 0 || c.spentMinor !== 0 || c.adjustedMinor !== 0)
    .sort((a, b) => (a.giftCardId === null ? 1 : 0) - (b.giftCardId === null ? 1 : 0) || a.reference.localeCompare(b.reference, undefined, { numeric: true }));

  return {
    asOf,
    currency: s.currency,
    tracking: s.tracking,
    giftCards: { totalMinor: cards.reduce((t, c) => t + c.balanceMinor, 0), cards },
    packages: { totalMinor: pk.reduce((t, p) => t + p.balanceMinor, 0), items: pk },
    other,
    paidAheadMinor,
  };
}

async function packageRows(db: pg.ClientBase, businessId: string, tz: string, asOf: string | null, onlyId?: string): Promise<PackageBalance[]> {
  // asOf null = everything recorded so far. The sale, its refunds and the
  // sessions' value come through app.package_value, which front desk staff
  // can read for every package (they can't read other people's payments).
  const before = asOf ? "($2::date::timestamp AT TIME ZONE $3)" : "NULL::timestamptz";
  const cutDate = (col: string) => (asOf ? `${col} < $2::date` : "true");
  const { rows } = await db.query(
    `SELECT cp.id, cp.kind, cp.name, cp.party_id, pa.display_name AS client, cp.sessions_total,
            to_char(cp.sold_at AT TIME ZONE $3, 'YYYY-MM-DD') AS sold_on, to_char(cp.expires_on, 'YYYY-MM-DD') AS expires_on,
            v.price, v.earned,
            coalesce((SELECT sum(pr.sessions) FROM package_redemptions pr
                       WHERE pr.client_package_id = cp.id AND pr.voided_at IS NULL
                         AND pr.occurred_at < coalesce(${before}, 'infinity')), 0)::int AS used,
            coalesce((SELECT sum(a.amount_minor) FROM liability_adjustments a
                       WHERE a.client_package_id = cp.id AND a.voided_at IS NULL AND ${cutDate("a.occurred_on")}), 0)::bigint AS adjusted
       FROM client_packages cp
       CROSS JOIN LATERAL app.package_value(cp.id, ${before}) v
       LEFT JOIN parties pa ON pa.id = cp.party_id
      WHERE cp.business_id = $1 AND cp.voided_at IS NULL AND v.live
        AND cp.sold_at < coalesce(${before}, 'infinity')
        AND ($4::uuid IS NULL OR cp.id = $4) AND $2::date IS NOT NULL
      ORDER BY cp.sold_at, cp.created_at`,
    [businessId, asOf ?? "1970-01-01", tz, onlyId ?? null],
  );
  return rows.map((r) => {
    const price = Number(r.price), earned = Number(r.earned), adjusted = Number(r.adjusted);
    return {
      id: r.id, kind: r.kind, name: r.name, client: r.client ?? null, clientId: r.party_id ?? null,
      soldOn: r.sold_on, expiresOn: r.expires_on, sessionsTotal: r.sessions_total, sessionsUsed: r.used,
      priceMinor: price, earnedMinor: earned, adjustedMinor: adjusted, balanceMinor: price - earned + adjusted,
    };
  });
}

/** Every other liability category: money in from payment lines (less refunds), out through expenses. */
async function categoryBalances(db: pg.ClientBase, businessId: string, tz: string, asOf: string): Promise<CategoryBalance[]> {
  const { rows } = await db.query(
    `WITH skip AS (
       SELECT category_id FROM category_defaults
        WHERE business_id = $1 AND purpose IN ('payment_line:gift_card_sale', 'payment_line:package_sale')
     ), inflow AS (
       SELECT l.category_id, sum(l.amount_minor)::bigint AS amt FROM effective_payment_lines l
        WHERE l.business_id = $1 AND l.status = 'completed' AND l.kind NOT IN ('gift_card_sale', 'package_sale')
          AND l.occurred_at < ($2::date::timestamp AT TIME ZONE $3)
        GROUP BY 1
     ), refunded AS (
       SELECT l.category_id, sum(rl.amount_minor)::bigint AS amt
         FROM refund_lines rl JOIN refunds r ON r.id = rl.refund_id AND r.voided_at IS NULL
         JOIN effective_payment_lines l ON l.id = rl.payment_line_id
        WHERE r.business_id = $1 AND rl.voided_at IS NULL AND l.kind NOT IN ('gift_card_sale', 'package_sale')
          AND r.occurred_at < ($2::date::timestamp AT TIME ZONE $3)
        GROUP BY 1
     ), outflow AS (
       SELECT e.category_id, sum(e.amount_minor)::bigint AS amt FROM effective_expense_lines e
        WHERE e.business_id = $1 AND e.incurred_on < $2::date
        GROUP BY 1
     )
     SELECT c.id, c.name,
            coalesce(inflow.amt, 0) - coalesce(refunded.amt, 0) AS inflow, coalesce(outflow.amt, 0) AS outflow
       FROM categories c
       LEFT JOIN inflow ON inflow.category_id = c.id
       LEFT JOIN refunded ON refunded.category_id = c.id
       LEFT JOIN outflow ON outflow.category_id = c.id
      WHERE c.business_id = $1 AND c.type = 'liability' AND c.id NOT IN (SELECT category_id FROM skip)
        AND (inflow.amt IS NOT NULL OR outflow.amt IS NOT NULL)
      ORDER BY c.sort_order, c.name`,
    [businessId, asOf, tz],
  );
  return rows.map((r) => ({
    categoryId: r.id, name: r.name, inMinor: Number(r.inflow), outMinor: Number(r.outflow),
    balanceMinor: Number(r.inflow) - Number(r.outflow),
  }));
}

/** One client package with its uses, for its own page and the redeem form. */
export async function clientPackage(db: pg.ClientBase, businessId: string, id: string) {
  const s = await settings(db, businessId);
  const p = (await packageRows(db, businessId, s.tz, null, id))[0];
  if (!p) return null;
  const uses = await db.query(
    `SELECT pr.id, to_char(pr.occurred_at AT TIME ZONE $2, 'YYYY-MM-DD') AS date, pr.sessions, pr.value_minor::bigint AS value,
            pa.display_name AS practitioner, pr.voided_at IS NOT NULL AS voided
       FROM package_redemptions pr LEFT JOIN parties pa ON pa.id = pr.practitioner_party_id
      WHERE pr.client_package_id = $1 ORDER BY pr.occurred_at, pr.created_at`,
    [id, s.tz],
  );
  return {
    ...p,
    currency: s.currency,
    uses: uses.rows.map((u) => ({ id: u.id, date: u.date, sessions: u.sessions, valueMinor: Number(u.value), practitioner: u.practitioner, voided: u.voided })),
  };
}

/** Packages with sessions left, newest first, optionally for one client. For the front desk. */
export async function openPackages(db: pg.ClientBase, businessId: string, opts: { clientId?: string } = {}) {
  const s = await settings(db, businessId);
  return (await packageRows(db, businessId, s.tz, null))
    .filter((p) => p.sessionsUsed < p.sessionsTotal && (!opts.clientId || p.clientId === opts.clientId))
    .reverse();
}

/**
 * Records sessions used from a package. Its value is the package price (less
 * refunds) spread evenly over its sessions; the last session takes whatever
 * is left, so the package always earns exactly its price.
 */
export async function redeemSessions(
  db: pg.ClientBase,
  businessId: string,
  v: { packageId: string; occurredAt: string; sessions?: number; practitionerId?: string | null },
): Promise<{ id: string; valueMinor: number }> {
  const sessions = v.sessions ?? 1;
  if (!Number.isInteger(sessions) || sessions < 1 || sessions > 100) throw new Error("Use between 1 and 100 sessions");
  const s = await settings(db, businessId);
  // Two taps on the last session: the sessions_left trigger refuses the second.
  const p = (await packageRows(db, businessId, s.tz, null, v.packageId))[0];
  if (!p) throw new Error("That package wasn't found");
  const left = p.sessionsTotal - p.sessionsUsed;
  if (sessions > left) throw new Error(left === 0 ? "This package has no sessions left" : `Only ${left} ${left === 1 ? "session is" : "sessions are"} left`);
  const price = p.priceMinor, earned = p.earnedMinor; // after refunds, through app.package_value
  const remaining = Math.max(0, price - earned);
  const value = sessions === left ? remaining : Math.min(remaining, Math.round((price * sessions) / p.sessionsTotal));
  const category = (await db.query(
    "SELECT id FROM categories WHERE business_id = $1 AND template_key = 'inc_packages' AND archived_at IS NULL",
    [businessId],
  )).rows[0]?.id ?? null;
  const { rows } = await db.query(
    `INSERT INTO package_redemptions (business_id, client_package_id, occurred_at, sessions, value_minor, practitioner_party_id, category_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
    [businessId, v.packageId, v.occurredAt, sessions, value, v.practitionerId ?? null, category],
  );
  return { id: rows[0].id, valueMinor: value };
}

/** Undoes a session use. Owner or bookkeeper (RLS). */
export async function voidRedemption(db: pg.ClientBase, businessId: string, id: string, reason: string): Promise<void> {
  const r = await db.query(
    `UPDATE package_redemptions SET voided_at = now(), voided_by = app.current_user_id(), void_reason = left($3, 140)
      WHERE business_id = $1 AND id = $2 AND voided_at IS NULL`,
    [businessId, id, reason || "Entered by mistake"],
  );
  if (r.rowCount === 0) throw new Error("Only an owner or bookkeeper can undo a session");
}

/** Corrects a balance, or records one as expired. Owner or bookkeeper (RLS). */
export async function adjustBalance(
  db: pg.ClientBase,
  businessId: string,
  v: { kind: "gift_card" | "package"; reason: "expired" | "correction"; occurredOn: string; amountMinor: number;
    giftCardId?: string | null; packageId?: string | null; note?: string },
): Promise<string> {
  if (!ISO_DATE.test(v.occurredOn)) throw new Error("Pick a date");
  if (!Number.isSafeInteger(v.amountMinor) || v.amountMinor === 0) throw new Error("Enter an amount");
  if (v.reason === "expired" && v.amountMinor > 0) throw new Error("An expired balance lowers what's owed");
  const { rows } = await db.query(
    `INSERT INTO liability_adjustments (business_id, kind, reason, occurred_on, amount_minor, currency, gift_card_id, client_package_id, note)
     VALUES ($1, $2, $3, $4, $5, (SELECT currency FROM businesses WHERE id = $1), $6, $7, $8) RETURNING id`,
    [businessId, v.kind, v.reason, v.occurredOn, v.amountMinor, v.giftCardId ?? null, v.packageId ?? null, v.note?.trim().slice(0, 140) || null],
  );
  return rows[0].id;
}

/** Gift cards on file, for picking one in the payment form. */
export async function listGiftCards(db: pg.ClientBase, businessId: string) {
  const { rows } = await db.query(
    "SELECT id, reference FROM gift_cards WHERE business_id = $1 AND voided_at IS NULL ORDER BY lower(reference) LIMIT 1000",
    [businessId],
  );
  return rows.map((r) => ({ id: r.id as string, reference: r.reference as string }));
}
