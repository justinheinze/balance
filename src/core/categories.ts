// The chart of accounts for one business, and the tax-line mapping the owner
// edits with their preparer. Nothing here decides a tax question: the mapping
// is whatever the business enters, and a mapping nobody has touched yet stays
// marked as a placeholder.
//
// Every function must run inside a transaction with the user's RLS context set.

import type pg from "pg";

export const CATEGORY_TYPES = ["income", "expense", "liability", "equity", "asset"] as const;
export type CategoryType = (typeof CATEGORY_TYPES)[number];

export interface Category {
  id: string;
  name: string;
  type: CategoryType;
  onPnl: boolean;
  taxLineCode: string | null;
  taxLineLabel: string | null;
  taxLineIsPlaceholder: boolean;
  archived: boolean;
}

/** Raised for problems the person can fix; the message is safe to show. */
export class CategoryError extends Error {}

const clean = (v: string | null | undefined, max: number) => {
  const t = (v ?? "").trim();
  if (t.length > max) throw new CategoryError(`Keep that under ${max} characters.`);
  return t || null;
};

function explain(e: unknown): never {
  const err = e as { code?: string; constraint?: string };
  if (err.code === "23505") throw new CategoryError("There is already a category with that name.");
  if (err.code === "42501") throw new CategoryError("Your role can't edit categories.");
  throw e;
}

export async function listCategories(db: pg.ClientBase, businessId: string, includeArchived = false): Promise<Category[]> {
  const { rows } = await db.query(
    `SELECT id, name, type, on_pnl, tax_line_code, tax_line_label, tax_line_is_placeholder, archived_at
       FROM categories WHERE business_id = $1 AND ($2 OR archived_at IS NULL) ORDER BY sort_order, name`,
    [businessId, includeArchived],
  );
  return rows.map((r) => ({
    id: r.id, name: r.name, type: r.type, onPnl: r.on_pnl, taxLineCode: r.tax_line_code, taxLineLabel: r.tax_line_label,
    taxLineIsPlaceholder: r.tax_line_is_placeholder, archived: r.archived_at !== null,
  }));
}

/** Renames a category and sets its tax line. Changing the tax line clears the placeholder mark (database trigger). */
export async function updateCategory(db: pg.ClientBase, businessId: string, id: string, c: { name: string; taxLineCode?: string | null; taxLineLabel?: string | null }): Promise<void> {
  const name = clean(c.name, 80);
  if (!name) throw new CategoryError("A category needs a name.");
  try {
    await db.query(
      `UPDATE categories SET name = $3, tax_line_code = $4, tax_line_label = $5 WHERE id = $2 AND business_id = $1
          AND (name, tax_line_code, tax_line_label) IS DISTINCT FROM ($3, $4, $5)`,
      [businessId, id, name, clean(c.taxLineCode, 20), clean(c.taxLineLabel, 120)],
    );
  } catch (e) {
    explain(e);
  }
}

/** Marks a tax line as agreed without changing it, e.g. after the preparer says the suggested line is right. */
export async function confirmTaxLine(db: pg.ClientBase, businessId: string, id: string): Promise<void> {
  await db.query("UPDATE categories SET tax_line_is_placeholder = false WHERE id = $2 AND business_id = $1 AND tax_line_is_placeholder", [businessId, id]);
}

/**
 * Adds an income or expense category (the kinds a business adds day to day).
 * Its tax line starts as a placeholder until someone confirms or edits it.
 */
export async function addCategory(db: pg.ClientBase, businessId: string, c: { name: string; type: "income" | "expense"; taxLineCode?: string | null; taxLineLabel?: string | null }): Promise<string> {
  const name = clean(c.name, 80);
  if (!name) throw new CategoryError("A category needs a name.");
  if (c.type !== "income" && c.type !== "expense") throw new CategoryError("Choose income or expense.");
  try {
    const { rows } = await db.query(
      `INSERT INTO categories (business_id, name, type, on_pnl, tax_line_code, tax_line_label, sort_order)
       SELECT $1, $2, $3::category_type, true, $4, $5,
              coalesce((SELECT max(sort_order) FROM categories WHERE business_id = $1 AND type = $3::category_type), 0) + 1
       RETURNING id`,
      [businessId, name, c.type, clean(c.taxLineCode, 20), clean(c.taxLineLabel, 120)],
    );
    return rows[0].id;
  } catch (e) {
    explain(e);
  }
}

/** Hides a category from the entry forms, or brings it back. Past entries keep it. */
export async function setArchived(db: pg.ClientBase, businessId: string, id: string, archived: boolean): Promise<void> {
  if (archived) {
    const used = await db.query("SELECT 1 FROM category_defaults WHERE business_id = $1 AND category_id = $2 LIMIT 1", [businessId, id]);
    if (used.rowCount) throw new CategoryError("This category is where new entries go by default, so it can't be archived.");
  }
  await db.query(
    "UPDATE categories SET archived_at = CASE WHEN $3 THEN coalesce(archived_at, now()) END WHERE id = $2 AND business_id = $1",
    [businessId, id, archived],
  );
}
