import "server-only";
import { DateTime } from "luxon";
import { formatRate } from "@/core/sales-tax";
import { loadInvoiceSettings } from "@/core/invoices";
import type { Actor } from "@/core/ledger";
import { ledger } from "@/lib/db";
import { formOptions } from "@/lib/queries";

/** What the invoice form needs: clients, income categories, sales tax rates and the defaults. */
export async function invoiceFormData(actor: Actor) {
  const o = await formOptions(actor);
  const { settings, defaults, emails } = await ledger.tx(actor, async (db) => ({
    settings: await loadInvoiceSettings(db, actor.businessId),
    defaults: Object.fromEntries((await db.query(
      "SELECT purpose, category_id FROM category_defaults WHERE business_id = $1 AND purpose IN ('payment_line:service', 'payment_line:product')",
      [actor.businessId],
    )).rows.map((r) => [r.purpose, r.category_id as string])),
    emails: new Map((await db.query("SELECT id, email FROM parties WHERE business_id = $1 AND type = 'client' AND email IS NOT NULL", [actor.businessId])).rows.map((r) => [r.id as string, r.email as string])),
  }));
  const today = DateTime.now().setZone(o.timeZone);
  const t = o.taxableDefault;
  return {
    currency: o.currency,
    clients: o.clients.map((c) => ({ ...c, email: emails.get(c.id) ?? null })),
    categories: o.categories.filter((c) => c.type === "income").map((c) => ({ id: c.id, name: c.name })),
    rates: o.salesTaxRates.map((r) => ({ ...r, label: `${r.name} (${formatRate(r.milliPct)})` })),
    defaults: {
      service: defaults["payment_line:service"] ?? "", product: defaults["payment_line:product"] ?? "",
      taxService: t === "services" || t === "both", taxProduct: t === "products" || t === "both",
    },
    today: today.toISODate()!,
    due: today.plus({ days: settings.dueDays }).toISODate()!,
  };
}
