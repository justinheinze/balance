import "server-only";
import type pg from "pg";
import type { Actor } from "@/core/ledger";
import { ledger } from "./db";
import { businessTypeInfo, type BusinessTerms } from "@/core/business-types";

export interface FormOptions {
  currency: string;
  timeZone: string;
  categories: { id: string; name: string; type: string; onPnl: boolean }[];
  clients: { id: string; name: string }[];
  vendors: { id: string; name: string }[];
  practitioners: { id: string; name: string }[];
  accounts: { id: string; label: string }[];
  profile: {
    sells_retail: boolean | null; collects_sales_tax: boolean | null; sells_gift_cards: boolean | null;
    sells_packages: boolean | null; onboarding_completed_at: Date | null; practitioner_arrangement: string | null;
  };
  /** The business's named sales tax rates, active ones only, in display order. */
  salesTaxRates: { id: string; name: string; milliPct: number }[];
  /** Which line kinds the payment form ticks "Taxable" on by default. */
  taxableDefault: "products" | "services" | "both" | "none" | null;
  /** "per_card": the form asks which card was sold or spent. */
  giftCardTracking: "total" | "per_card";
  giftCards: { id: string; reference: string }[];
  /** The business's words for the people who do the work and the rent they pay. */
  terms: BusinessTerms;
}

/** Everything the entry forms need, read as the user (RLS applies), in one trip to the database. */
export async function formOptions(actor: Actor): Promise<FormOptions> {
  const one = (text: string) => ({ text, values: [actor.businessId] });
  const [business, categories, parties, accounts, profiles, taxes, cards, rates] = await ledger.ask(actor, [
    one("SELECT currency, time_zone FROM businesses WHERE id = $1"),
    one("SELECT id, name, type, on_pnl FROM categories WHERE business_id = $1 AND archived_at IS NULL ORDER BY sort_order, name"),
    one("SELECT id, type, display_name FROM parties WHERE business_id = $1 AND voided_at IS NULL ORDER BY display_name LIMIT 500"),
    one("SELECT id, nickname, last_four FROM accounts WHERE business_id = $1 AND archived_at IS NULL ORDER BY nickname"),
    one("SELECT * FROM business_profiles WHERE business_id = $1"),
    one("SELECT sales_tax_taxable_default, gift_card_tracking FROM business_tax_settings WHERE business_id = $1"),
    // Cards are listed only for a business that tracks them one by one.
    one(`SELECT id, reference FROM gift_cards
          WHERE business_id = $1 AND voided_at IS NULL
            AND EXISTS (SELECT 1 FROM business_tax_settings t WHERE t.business_id = $1 AND t.gift_card_tracking = 'per_card')
          ORDER BY lower(reference) LIMIT 1000`),
    one("SELECT id, name, rate_milli_pct FROM sales_tax_rates WHERE business_id = $1 AND archived_at IS NULL ORDER BY sort_order, rate_milli_pct, name"),
  ]) as [pg.QueryResult, pg.QueryResult, pg.QueryResult, pg.QueryResult, pg.QueryResult, pg.QueryResult, pg.QueryResult, pg.QueryResult];
  const b = business.rows[0];
  const profile = profiles.rows[0] ?? {};
  const tax = taxes.rows[0];
  const byType = (t: string) => parties.rows.filter((p) => p.type === t).map((p) => ({ id: p.id, name: p.display_name }));
  return {
    currency: b.currency,
    timeZone: b.time_zone,
    categories: categories.rows.map((c) => ({ id: c.id, name: c.name, type: c.type, onPnl: c.on_pnl })),
    clients: byType("client"),
    vendors: byType("vendor"),
    terms: businessTypeInfo(profile.business_type).terms,
    practitioners: byType("practitioner"),
    accounts: accounts.rows.map((a) => ({ id: a.id, label: a.last_four ? `${a.nickname} ••${a.last_four}` : a.nickname })),
    profile,
    salesTaxRates: rates.rows.map((r) => ({ id: r.id, name: r.name, milliPct: Number(r.rate_milli_pct) })),
    taxableDefault: tax?.sales_tax_taxable_default ?? null,
    giftCardTracking: tax?.gift_card_tracking ?? "total",
    giftCards: cards.rows.map((c) => ({ id: c.id, reference: c.reference })),
  };
}
