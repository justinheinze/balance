// Fixing entries after they are saved. Source data is never edited: a changed
// category is an override layered on top (so a re-import can't undo it), and a
// mistaken payment or expense is voided, not deleted. Both are in the audit log.
//
// Every function must run inside a transaction with the user's RLS context set.

import type pg from "pg";

/** Raised for problems the person can fix; the message is safe to show. */
export class CorrectionError extends Error {}

const LINE_TABLES = ["payment_lines", "expense_lines", "fees"] as const;
export type LineTable = (typeof LINE_TABLES)[number];

/** Sets the category of one payment line, expense line or fee. */
export async function setCategory(db: pg.ClientBase, businessId: string, userId: string, table: LineTable, recordId: string, categoryId: string): Promise<void> {
  if (!LINE_TABLES.includes(table)) throw new Error("Unknown table");
  const current = (
    await db.query(
      `SELECT coalesce((app.override_value($3, t.id, 'category_id') #>> '{}')::uuid, t.category_id) AS category_id
         FROM ${table} t WHERE t.id = $1 AND t.business_id = $2`,
      [recordId, businessId, table],
    )
  ).rows[0];
  if (!current) throw new CorrectionError("That entry no longer exists.");
  if (current.category_id === categoryId) return;
  try {
    await db.query(
      `UPDATE overrides SET superseded_at = now(), superseded_by = $4
        WHERE business_id = $1 AND record_table = $2 AND record_id = $3 AND field = 'category_id' AND superseded_at IS NULL`,
      [businessId, table, recordId, userId],
    );
    await db.query(
      `INSERT INTO overrides (business_id, record_table, record_id, field, value, created_by) VALUES ($1, $2, $3, 'category_id', to_jsonb($4::text), $5)`,
      [businessId, table, recordId, categoryId, userId],
    );
  } catch (e) {
    const err = e as { code?: string; message?: string };
    if (/category not found/.test(err.message ?? "")) throw new CorrectionError("Choose a category from the list.");
    if (err.code === "42501") throw new CorrectionError("Your role can't change categories.");
    throw e;
  }
}

/** Voids a payment or expense entered by mistake. It drops out of every report but stays on record with the reason. */
export async function voidRecord(db: pg.ClientBase, businessId: string, userId: string, table: "payments" | "expenses", id: string, reason: string): Promise<void> {
  if (table !== "payments" && table !== "expenses") throw new Error("Unknown table");
  const why = reason.trim();
  if (why.length < 3) throw new CorrectionError("Say briefly why this is being voided.");
  if (why.length > 200) throw new CorrectionError("Keep the reason under 200 characters.");
  if (/\d{8,}/.test(why)) throw new CorrectionError("Leave account and card numbers out of the reason.");
  if (table === "payments") {
    const linked = await db.query("SELECT 1 FROM payout_items WHERE payment_id = $1 LIMIT 1", [id]);
    if (linked.rowCount) throw new CorrectionError("This payment is part of a deposit, so it can't be voided here. Record a refund instead.");
  }
  const res = await db.query(
    `UPDATE ${table} SET voided_at = now(), voided_by = $3, void_reason = $4 WHERE id = $1 AND business_id = $2 AND voided_at IS NULL`,
    [id, businessId, userId, why],
  );
  if (res.rowCount !== 1) throw new CorrectionError("That entry was already voided, or your role can't void it.");
}
