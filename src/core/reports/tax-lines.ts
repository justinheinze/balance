// Tax category summary: the profit and loss regrouped by the tax form line
// each category maps to. It reads the same entries as the P&L, so the two
// always agree. Which line a category maps to is per-business data the owner
// and preparer edit; placeholder mappings are marked, never presented as
// decided.
//
// Must run inside a transaction with the user's RLS context set.

import type pg from "pg";
import { pnlLedger, type DateRange, type PnlSection } from "./pnl";

export interface TaxLineCategory {
  categoryId: string | null;
  name: string;
  /** The P&L row key, for drilling down to the entries. */
  rowKey: string;
  amountMinor: number;
}

export interface TaxLine {
  section: Exclude<PnlSection, "notOnPnl">;
  /** Null when no line is assigned. */
  code: string | null;
  label: string;
  /** True when any category in this line still has the seeded placeholder mapping. */
  placeholder: boolean;
  amountMinor: number;
  categories: TaxLineCategory[];
}

export interface TaxLineSummary {
  from: string;
  to: string;
  currency: string;
  income: TaxLine[];
  expenses: TaxLine[];
  totals: { incomeMinor: number; expensesMinor: number; netMinor: number };
  /** True when the owner chose "Ask my preparer" for the mapping, or any line in use is a placeholder. */
  mappingUnconfirmed: boolean;
}

export const NO_TAX_LINE = "No tax line assigned";

// Natural order for codes like "1", "8", "24a", "27a".
function codeOrder(a: string | null, b: string | null) {
  if (a === b) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return a.localeCompare(b, "en", { numeric: true });
}

export async function taxLineSummary(db: pg.ClientBase, businessId: string, range: DateRange): Promise<TaxLineSummary> {
  const { s, cats, entries } = await pnlLedger(db, businessId, range);
  const lines = new Map<string, TaxLine>();

  for (const e of entries) {
    if (e.section === "notOnPnl") continue;
    const cat = e.categoryId ? cats.get(e.categoryId) : undefined;
    const code = cat?.tax_line_code ?? null;
    const label = cat?.tax_line_label ?? NO_TAX_LINE;
    const id = `${e.section}|${code ?? ""}|${code ? "" : label}`;
    const line = lines.get(id) ?? { section: e.section, code, label, placeholder: false, amountMinor: 0, categories: [] };
    if (cat?.tax_line_is_placeholder && code) line.placeholder = true;
    line.amountMinor += e.amountMinor;
    let c = line.categories.find((x) => x.rowKey === e.key);
    if (!c) line.categories.push((c = { categoryId: e.categoryId, name: e.name, rowKey: e.key, amountMinor: 0 }));
    c.amountMinor += e.amountMinor;
    lines.set(id, line);
  }

  const sorted = (section: TaxLine["section"]) =>
    [...lines.values()]
      .filter((l) => l.section === section)
      .sort((a, b) => codeOrder(a.code, b.code) || a.label.localeCompare(b.label))
      .map((l) => ({ ...l, categories: l.categories.sort((a, b) => a.name.localeCompare(b.name)) }));
  const income = sorted("income");
  const expenses = sorted("expenses");
  const incomeMinor = income.reduce((t, l) => t + l.amountMinor, 0);
  const expensesMinor = expenses.reduce((t, l) => t + l.amountMinor, 0);

  return {
    from: range.from,
    to: range.to,
    currency: s.currency,
    income,
    expenses,
    totals: { incomeMinor, expensesMinor, netMinor: incomeMinor - expensesMinor },
    mappingUnconfirmed: s.ask_preparer.includes("category_tax_lines") || [...income, ...expenses].some((l) => l.placeholder),
  };
}
