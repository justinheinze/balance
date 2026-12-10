"use server";
import { findInBooks, parseFind } from "@/core/find";
import { formatMoney } from "@/core/money";
import { can } from "@/core/roles";
import { ledger } from "@/lib/db";
import { requireMembership } from "@/lib/session";

export interface FoundEntry { key: string; href: string; title: string; sub: string; amount: string; flag?: string }

/** Payments and expenses matching what was typed in the search sheet, for roles that can see those lists. */
export async function findEntries(businessId: string, typed: string): Promise<FoundEntry[]> {
  const m = await requireMembership(businessId);
  const see = { payments: can(m.role, "viewReports"), expenses: can(m.role, "viewReports") || can(m.role, "recordExpense") };
  if (typeof typed !== "string" || (!see.payments && !see.expenses)) return [];
  const hits = await ledger.tx(m.actor, async (db) => {
    const currency = (await db.query("SELECT currency FROM businesses WHERE id = $1", [businessId])).rows[0]?.currency as string | undefined;
    if (!currency) return [];
    return findInBooks(db, businessId, parseFind(typed.slice(0, 80), currency), see);
  });
  return hits.map((h) => ({
    key: `${h.kind}-${h.id}`,
    href: `/b/${businessId}/${h.kind === "payment" ? "payments" : "expenses"}/${h.id}`,
    title: h.title,
    sub: `${h.kind === "payment" ? "Payment" : "Expense"}, ${h.date}`,
    amount: formatMoney(h.amountMinor, h.currency),
    flag: h.flag,
  }));
}
