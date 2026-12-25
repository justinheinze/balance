// Sales tax report for a filing period: sales split into taxable (by rate),
// not taxable and not recorded; the tax collected at each rate; what each
// rate would have collected on its taxable sales, so a mistyped tax line
// shows up; tax paid to the state in the period; and what is still owed.
//
// It records and organizes, never decides. Which sales are taxable and at
// what rate is whatever was recorded on each line. The return itself is
// filed by the owner or preparer from these numbers.
//
// Sales are service and product lines less discounts. Tips, gift card sales
// and package sales are shown apart and not counted as sales. Refunds given
// in the period reduce the bucket of the line they reverse, the same way the
// P&L counts them.
//
// Sales an app store or reseller made for the business are left out of every
// bucket and shown apart: the store was the seller, so it collected and paid
// that tax, and the business doesn't report those sales.
//
// Tax paid is any expense in the category sales tax lines post to (the
// "Sales tax collected" liability by default).
//
// Every number has a key; salesTaxEntries(key) lists the entries behind it,
// from the same loader, so the report and its drill-down cannot disagree.
//
// Must run inside a transaction with the user's RLS context set.

import type pg from "pg";
import type { DateRange } from "./pnl";
import { taxAt } from "../sales-tax";
import { atOnce } from "../ahead";

export const NO_RATE = "none";

const US_STATES: Record<string, string> = {
  AL: "Alabama", AK: "Alaska", AZ: "Arizona", AR: "Arkansas", CA: "California", CO: "Colorado", CT: "Connecticut", DE: "Delaware",
  DC: "District of Columbia", FL: "Florida", GA: "Georgia", HI: "Hawaii", ID: "Idaho", IL: "Illinois", IN: "Indiana", IA: "Iowa",
  KS: "Kansas", KY: "Kentucky", LA: "Louisiana", ME: "Maine", MD: "Maryland", MA: "Massachusetts", MI: "Michigan", MN: "Minnesota",
  MS: "Mississippi", MO: "Missouri", MT: "Montana", NE: "Nebraska", NV: "Nevada", NH: "New Hampshire", NJ: "New Jersey",
  NM: "New Mexico", NY: "New York", NC: "North Carolina", ND: "North Dakota", OH: "Ohio", OK: "Oklahoma", OR: "Oregon",
  PA: "Pennsylvania", PR: "Puerto Rico", RI: "Rhode Island", SC: "South Carolina", SD: "South Dakota", TN: "Tennessee", TX: "Texas",
  UT: "Utah", VT: "Vermont", VA: "Virginia", WA: "Washington", WV: "West Virginia", WI: "Wisconsin", WY: "Wyoming",
};

/** A place code in words: "US-TX" is Texas, "CA-ON" is "ON, Canada", "DE" is Germany. */
export function placeName(code: string): string {
  const [country, region] = code.split("-") as [string, string | undefined];
  if (country === "US" && region) return US_STATES[region] ?? `${region}, United States`;
  let name = country;
  try {
    name = new Intl.DisplayNames(["en"], { type: "region" }).of(country) ?? country;
  } catch { /* an unknown code is shown as it is */ }
  return region ? `${region}, ${name}` : name;
}

export interface SalesTaxEntry {
  key: string;
  /** Calendar date in the business's time zone. */
  date: string;
  description: string;
  amountMinor: number;
  source: { type: "payment" | "refund" | "expense"; id: string };
}

export interface RateRow {
  /** Rate id, or NO_RATE when the line has no rate recorded. */
  rateId: string;
  name: string;
  milliPct: number | null;
  archived: boolean;
  taxableMinor: number;
  collectedMinor: number;
  /** taxable × rate, rounded once on the total. Null when there is no rate. */
  expectedMinor: number | null;
  /** collected − expected. */
  differenceMinor: number | null;
  taxableKey: string;
  collectedKey: string;
}

export interface PlaceRow {
  /** Country, with the state or province where there is one: "US-TX", "CA-ON", "DE". */
  place: string;
  salesMinor: number;
  taxableMinor: number;
  collectedMinor: number;
  salesKey: string;
  taxableKey: string;
  collectedKey: string;
}

export interface SalesTaxReport {
  from: string;
  to: string;
  currency: string;
  salesMinor: number;
  taxableMinor: number;
  nonTaxableMinor: number;
  notRecordedMinor: number;
  /** Tips, gift card sales and package sales: not sales for this report. */
  otherMinor: number;
  /** Sales (and the tax on them) that an app store or reseller made and reported itself. */
  byStoreMinor: number;
  rates: RateRow[];
  /**
   * Sales by where the customer was, for the lines whose source said
   * ("US-TX", "DE"). Empty when no line in the period has a place.
   */
  places: PlaceRow[];
  collectedMinor: number;
  paidMinor: number;
  /** All tax collected through the end of the period, less all tax paid through then. */
  owedAtEndMinor: number;
  /** Lines with tax recorded but none of the sale lines on the same payment marked taxable. */
  taxWithoutTaxableCount: number;
  salesTaxCategoryId: string | null;
  keys: { sales: string; nonTaxable: string; notRecorded: string; other: string; paid: string; taxable: string; collected: string; byStore: string };
}

const SALE_KINDS = new Set(["service", "product", "discount", "digital_sale", "in_app_purchase", "subscription", "shipping"]);
const KIND_LABELS: Record<string, string> = {
  service: "Service", product: "Product", tip: "Tip", sales_tax: "Sales tax", discount: "Discount",
  gift_card_sale: "Gift card sold", package_sale: "Package sold", room_rent: "Room rent",
  digital_sale: "App or software sale", in_app_purchase: "In-app purchase", subscription: "Subscription", store_tax: "Tax the store collected",
  shipping: "Shipping charged", royalty: "Royalty",
};

export const KEYS = {
  sales: "sales", nonTaxable: "nontaxable", notRecorded: "unrecorded", other: "other", paid: "paid", byStore: "store",
  taxable: "taxable", collected: "collected",
  taxableAt: (rateId: string) => `taxable:${rateId}`,
  collectedAt: (rateId: string) => `collected:${rateId}`,
  placeSales: (place: string) => `place:${place}:sales`,
  placeTaxable: (place: string) => `place:${place}:taxable`,
  placeCollected: (place: string) => `place:${place}:collected`,
};

interface Loaded {
  currency: string;
  rates: Map<string, { name: string; milliPct: number; archived: boolean }>;
  salesTaxCategoryId: string | null;
  /** Each entry carries every key it counts toward. */
  entries: (Omit<SalesTaxEntry, "key"> & { keys: string[] })[];
  owedAtEndMinor: number;
  taxWithoutTaxableCount: number;
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

async function load(db: pg.ClientBase, businessId: string, range: DateRange): Promise<Loaded> {
  if (!ISO_DATE.test(range.from) || !ISO_DATE.test(range.to) || range.to <= range.from) throw new Error("range must be YYYY-MM-DD with to after from");
  // Asked for in two rounds: what the period's questions need, then the period.
  const [business, rateRows, taxCategory] = await atOnce(db, [
    () => db.query("SELECT time_zone, currency FROM businesses WHERE id = $1", [businessId]),
    () => db.query("SELECT id, name, rate_milli_pct, archived_at IS NOT NULL AS archived FROM sales_tax_rates WHERE business_id = $1", [businessId]),
    () => db.query("SELECT category_id FROM category_defaults WHERE business_id = $1 AND purpose = 'payment_line:sales_tax'", [businessId]),
  ]);
  const b = business.rows[0];
  if (!b) throw new Error("Business not found");
  const tz = b.time_zone;

  const rates = new Map(
    rateRows
      .rows.map((r) => [r.id as string, { name: r.name as string, milliPct: Number(r.rate_milli_pct), archived: r.archived as boolean }]),
  );
  const salesTaxCategoryId: string | null = taxCategory.rows[0]?.category_id ?? null;

  // Payment lines received in the period, and refunds given in the period as
  // negative amounts against the line they reverse.
  const [lines, paid, owing] = await atOnce(db, [
    () => db.query(
    `WITH period AS (SELECT ($2::date::timestamp AT TIME ZONE $3) AS from_ts, ($4::date::timestamp AT TIME ZONE $3) AS to_ts)
     SELECT 'payment' AS source_type, l.payment_id AS source_id, l.payment_id, l.kind, l.taxable, l.sales_tax_rate_id, l.tax_region,
            l.amount_minor::bigint AS amount, to_char(l.occurred_at AT TIME ZONE $3, 'YYYY-MM-DD') AS date,
            pa.display_name AS party, l.occurred_at AS at, p.sold_for_you
       FROM effective_payment_lines l
       JOIN payments p ON p.id = l.payment_id
       LEFT JOIN parties pa ON pa.id = p.party_id, period
      WHERE l.business_id = $1 AND l.status = 'completed'
        AND l.occurred_at >= period.from_ts AND l.occurred_at < period.to_ts
     UNION ALL
     SELECT 'refund', r.id, l.payment_id, l.kind, l.taxable, l.sales_tax_rate_id, l.tax_region,
            -rl.amount_minor::bigint, to_char(r.occurred_at AT TIME ZONE $3, 'YYYY-MM-DD'), pa.display_name, r.occurred_at, p.sold_for_you
       FROM refund_lines rl
       JOIN refunds r ON r.id = rl.refund_id AND r.voided_at IS NULL
       JOIN effective_payment_lines l ON l.id = rl.payment_line_id
       JOIN payments p ON p.id = l.payment_id
       LEFT JOIN parties pa ON pa.id = p.party_id, period
      WHERE r.business_id = $1 AND rl.voided_at IS NULL
        AND r.occurred_at >= period.from_ts AND r.occurred_at < period.to_ts
      ORDER BY at`,
    [businessId, range.from, tz, range.to],
    ),
    () => db.query(
    `SELECT e.expense_id, e.amount_minor::bigint AS amount, to_char(e.incurred_on, 'YYYY-MM-DD') AS date,
            pa.display_name AS vendor, x.memo
       FROM effective_expense_lines e
       JOIN expenses x ON x.id = e.expense_id
       LEFT JOIN parties pa ON pa.id = x.vendor_party_id
      WHERE e.business_id = $1 AND e.category_id = $4 AND e.incurred_on >= $2::date AND e.incurred_on < $3::date
      ORDER BY e.incurred_on, x.created_at`,
    [businessId, range.from, range.to, salesTaxCategoryId],
    ),
    // What's owed at the end of the period: everything collected (less refunds)
    // through then, less everything paid through then.
    () => db.query(
    `SELECT
       coalesce((SELECT sum(l.amount_minor) FROM effective_payment_lines l
                  WHERE l.business_id = $1 AND l.kind = 'sales_tax' AND l.status = 'completed'
                    AND l.occurred_at < ($2::date::timestamp AT TIME ZONE $3)), 0)
     - coalesce((SELECT sum(rl.amount_minor) FROM refund_lines rl
                   JOIN refunds r ON r.id = rl.refund_id AND r.voided_at IS NULL
                   JOIN effective_payment_lines l ON l.id = rl.payment_line_id
                  WHERE r.business_id = $1 AND rl.voided_at IS NULL AND l.kind = 'sales_tax'
                    AND r.occurred_at < ($2::date::timestamp AT TIME ZONE $3)), 0)
     - coalesce((SELECT sum(e.amount_minor) FROM effective_expense_lines e
                  WHERE e.business_id = $1 AND e.category_id = $4 AND e.incurred_on < $2::date), 0) AS owed`,
    [businessId, range.to, tz, salesTaxCategoryId],
    ),
  ]);
  const owed = owing.rows[0];

  const entries: Loaded["entries"] = [];
  const taxedPayments = new Set<string>();
  const taxablePayments = new Set<string>();
  for (const r of lines.rows) {
    const amount = Number(r.amount);
    const label = KIND_LABELS[r.kind] ?? r.kind;
    const rateKey = r.sales_tax_rate_id ?? NO_RATE;
    const keys: string[] = [];
    if (r.sold_for_you) {
      keys.push(KEYS.byStore);
    } else if (SALE_KINDS.has(r.kind)) {
      keys.push(KEYS.sales);
      if (r.tax_region) keys.push(KEYS.placeSales(r.tax_region));
      if (r.taxable === true) {
        keys.push(KEYS.taxable, KEYS.taxableAt(rateKey));
        if (r.tax_region) keys.push(KEYS.placeTaxable(r.tax_region));
        taxablePayments.add(r.payment_id);
      } else if (r.taxable === false) keys.push(KEYS.nonTaxable);
      else keys.push(KEYS.notRecorded);
    } else if (r.kind === "sales_tax") {
      keys.push(KEYS.collected, KEYS.collectedAt(rateKey));
      if (r.tax_region) keys.push(KEYS.placeCollected(r.tax_region));
      if (r.source_type === "payment" && amount > 0) taxedPayments.add(r.payment_id);
    } else {
      keys.push(KEYS.other);
    }
    const taxNote = SALE_KINDS.has(r.kind) && !r.sold_for_you
      ? r.taxable === true ? (r.sales_tax_rate_id ? ` (taxable, ${rates.get(r.sales_tax_rate_id)?.name ?? "removed rate"})` : " (taxable)")
        : r.taxable === false ? " (not taxable)" : ""
      : "";
    entries.push({
      keys,
      date: r.date,
      description: `${r.source_type === "refund" ? `Refund: ${label.toLowerCase()}` : label}${taxNote}, ${r.party ?? "walk-in"}`,
      amountMinor: amount,
      source: { type: r.source_type, id: r.source_id },
    });
  }
  for (const r of paid.rows) {
    entries.push({
      keys: [KEYS.paid],
      date: r.date,
      description: [r.vendor ?? "No vendor", r.memo].filter(Boolean).join(", "),
      amountMinor: Number(r.amount),
      source: { type: "expense", id: r.expense_id },
    });
  }
  const taxWithoutTaxableCount = [...taxedPayments].filter((p) => !taxablePayments.has(p)).length;
  return { currency: b.currency, rates, salesTaxCategoryId, entries, owedAtEndMinor: Number(owed.owed), taxWithoutTaxableCount };
}

export async function salesTaxReport(db: pg.ClientBase, businessId: string, range: DateRange): Promise<SalesTaxReport> {
  const l = await load(db, businessId, range);
  const sum = (key: string) => l.entries.reduce((t, e) => t + (e.keys.includes(key) ? e.amountMinor : 0), 0);
  const used = new Set<string>();
  for (const e of l.entries) for (const k of e.keys) {
    const m = k.match(/^(?:taxable|collected):(.+)$/);
    if (m) used.add(m[1]!);
  }
  // Active rates always show, so an empty period still lists them.
  for (const [id, r] of l.rates) if (!r.archived) used.add(id);

  const rates: RateRow[] = [...used].map((id) => {
    const r = id === NO_RATE ? null : l.rates.get(id);
    const taxableMinor = sum(KEYS.taxableAt(id));
    const collectedMinor = sum(KEYS.collectedAt(id));
    const expectedMinor = r ? taxAt(taxableMinor, r.milliPct) : null;
    return {
      rateId: id,
      name: id === NO_RATE ? "No rate recorded" : r?.name ?? "Removed rate",
      milliPct: r?.milliPct ?? null,
      archived: r?.archived ?? false,
      taxableMinor, collectedMinor, expectedMinor,
      differenceMinor: expectedMinor === null ? null : collectedMinor - expectedMinor,
      taxableKey: KEYS.taxableAt(id),
      collectedKey: KEYS.collectedAt(id),
    };
  }).sort((a, b) => (a.rateId === NO_RATE ? 1 : 0) - (b.rateId === NO_RATE ? 1 : 0) || (a.milliPct ?? 0) - (b.milliPct ?? 0) || a.name.localeCompare(b.name));

  const placeCodes = new Set<string>();
  for (const e of l.entries) for (const k of e.keys) {
    const m = k.match(/^place:([^:]+):/);
    if (m) placeCodes.add(m[1]!);
  }
  const places: PlaceRow[] = [...placeCodes].sort().map((place) => ({
    place,
    salesMinor: sum(KEYS.placeSales(place)), taxableMinor: sum(KEYS.placeTaxable(place)), collectedMinor: sum(KEYS.placeCollected(place)),
    salesKey: KEYS.placeSales(place), taxableKey: KEYS.placeTaxable(place), collectedKey: KEYS.placeCollected(place),
  }));

  return {
    from: range.from,
    to: range.to,
    currency: l.currency,
    places,
    salesMinor: sum(KEYS.sales),
    taxableMinor: sum(KEYS.taxable),
    nonTaxableMinor: sum(KEYS.nonTaxable),
    notRecordedMinor: sum(KEYS.notRecorded),
    otherMinor: sum(KEYS.other),
    byStoreMinor: sum(KEYS.byStore),
    rates,
    collectedMinor: sum(KEYS.collected),
    paidMinor: sum(KEYS.paid),
    owedAtEndMinor: l.owedAtEndMinor,
    taxWithoutTaxableCount: l.taxWithoutTaxableCount,
    salesTaxCategoryId: l.salesTaxCategoryId,
    keys: { sales: KEYS.sales, nonTaxable: KEYS.nonTaxable, notRecorded: KEYS.notRecorded, other: KEYS.other, paid: KEYS.paid, taxable: KEYS.taxable, collected: KEYS.collected, byStore: KEYS.byStore },
  };
}

/** The entries behind one number on the report. */
export async function salesTaxEntries(db: pg.ClientBase, businessId: string, range: DateRange, key: string): Promise<{ currency: string; title: string; entries: SalesTaxEntry[] }> {
  const l = await load(db, businessId, range);
  const rateName = (id: string) => (id === NO_RATE ? "no rate recorded" : l.rates.get(id)?.name ?? "removed rate");
  const m = key.match(/^(taxable|collected):(.+)$/);
  const pl = key.match(/^place:([^:]+):(sales|taxable|collected)$/);
  const title =
    pl ? `${{ sales: "Sales", taxable: "Taxable sales", collected: "Tax collected" }[pl[2] as "sales" | "taxable" | "collected"]}, ${placeName(pl[1]!)}`
    : m ? (m[1] === "taxable" ? `Taxable sales, ${rateName(m[2]!)}` : `Tax collected, ${rateName(m[2]!)}`)
      : ({ sales: "Sales", nontaxable: "Sales not taxable", unrecorded: "Sales with taxable not recorded", other: "Tips, gift cards, packages and room rent",
           paid: "Tax paid to the state", taxable: "Taxable sales", collected: "Tax collected",
           store: "Sold by app stores and resellers" } as Record<string, string>)[key] ?? "Entries";
  return {
    currency: l.currency,
    title,
    entries: l.entries.filter((e) => e.keys.includes(key)).map(({ keys: _k, ...e }) => ({ ...e, key })),
  };
}
