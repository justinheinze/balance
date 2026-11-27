import "server-only";
import type { Actor } from "@/core/ledger";
import { ledger } from "./db";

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
    sells_packages: boolean | null; onboarding_completed_at: Date | null;
  };
  salesTaxRateBps: number | null;
}

/** Everything the entry forms need, read as the user (RLS applies). */
export function formOptions(actor: Actor): Promise<FormOptions> {
  return ledger.tx(actor, async (db) => {
    const b = (await db.query("SELECT currency, time_zone FROM businesses WHERE id = $1", [actor.businessId])).rows[0];
    const categories = await db.query(
      "SELECT id, name, type, on_pnl FROM categories WHERE business_id = $1 AND archived_at IS NULL ORDER BY sort_order, name",
      [actor.businessId],
    );
    const parties = await db.query(
      "SELECT id, type, display_name FROM parties WHERE business_id = $1 AND voided_at IS NULL ORDER BY display_name LIMIT 500",
      [actor.businessId],
    );
    const accounts = await db.query(
      "SELECT id, nickname, last_four FROM accounts WHERE business_id = $1 AND archived_at IS NULL ORDER BY nickname",
      [actor.businessId],
    );
    const profile = (await db.query("SELECT * FROM business_profiles WHERE business_id = $1", [actor.businessId])).rows[0] ?? {};
    const tax = (await db.query("SELECT sales_tax_prefill_rate_bps FROM business_tax_settings WHERE business_id = $1", [actor.businessId])).rows[0];
    const byType = (t: string) => parties.rows.filter((p) => p.type === t).map((p) => ({ id: p.id, name: p.display_name }));
    return {
      currency: b.currency,
      timeZone: b.time_zone,
      categories: categories.rows.map((c) => ({ id: c.id, name: c.name, type: c.type, onPnl: c.on_pnl })),
      clients: byType("client"),
      vendors: byType("vendor"),
      practitioners: byType("practitioner"),
      accounts: accounts.rows.map((a) => ({ id: a.id, label: a.last_four ? `${a.nickname} ••${a.last_four}` : a.nickname })),
      profile,
      salesTaxRateBps: tax?.sales_tax_prefill_rate_bps ?? null,
    };
  });
}
