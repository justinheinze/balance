// What assistants changed in the books, so a person can see each change and
// undo it. Assistant writes land directly (a product decision), are marked
// "assistant:<grant>" in the audit log, and are listed here. Undoing never
// deletes: a payment, expense or invoice is voided, a receipt is taken off its
// expense, and a category goes back to what it was before.
//
// Every function must run inside a transaction with the user's RLS context set.

import type pg from "pg";
import { CorrectionError, setCategory, voidRecord, type LineTable } from "./corrections";
import { InvoiceError, voidInvoice } from "./invoices";
import type { Actor } from "./ledger";

export type ChangeTable = "payments" | "expenses" | "invoices" | "receipts" | LineTable;

export interface ChangeInput {
  grantId: string;
  tool: string;
  summary: string;
  targetTable: ChangeTable;
  targetId: string;
  undo?: { bankLineId?: string; previousCategoryId?: string | null; /** The assistant's request_id, so a retry finds what it made. */ requestId?: string };
  /** For a tool that creates its target: a repeat of the same request returns the first record instead of adding another. */
  once?: boolean;
}

export interface AssistantChange {
  id: string;
  grantId: string;
  grantName: string;
  tool: string;
  summary: string;
  targetTable: ChangeTable;
  targetId: string;
  createdAt: Date;
  undoneAt: Date | null;
}

export async function recordChange(db: pg.ClientBase, actor: Actor, c: ChangeInput): Promise<string> {
  if (c.once) {
    const before = await db.query(
      `SELECT id FROM assistant_changes
        WHERE business_id = $1 AND grant_id = $2 AND tool = $3 AND target_table = $4 AND target_id = $5 AND undone_at IS NULL
        ORDER BY created_at LIMIT 1`,
      [actor.businessId, c.grantId, c.tool, c.targetTable, c.targetId],
    );
    if (before.rows[0]) return before.rows[0].id;
  }
  const { rows } = await db.query(
    `INSERT INTO assistant_changes (business_id, grant_id, user_id, tool, summary, target_table, target_id, undo)
     VALUES ($1, $2, $3, $4, left($5, 300), $6, $7, $8) RETURNING id`,
    [actor.businessId, c.grantId, actor.userId, c.tool, c.summary, c.targetTable, c.targetId, c.undo ?? {}],
  );
  return rows[0].id;
}

export async function listChanges(db: pg.ClientBase, businessId: string, opts: { grantId?: string; limit?: number } = {}): Promise<AssistantChange[]> {
  const { rows } = await db.query(
    `SELECT c.id, c.grant_id, g.name AS grant_name, c.tool, c.summary, c.target_table, c.target_id, c.created_at, c.undone_at
       FROM assistant_changes c JOIN assistant_grants g ON g.id = c.grant_id
      WHERE c.business_id = $1 AND ($2::uuid IS NULL OR c.grant_id = $2)
      ORDER BY c.created_at DESC LIMIT $3`,
    [businessId, opts.grantId ?? null, opts.limit ?? 50],
  );
  return rows.map((r) => ({
    id: r.id, grantId: r.grant_id, grantName: r.grant_name, tool: r.tool, summary: r.summary, targetTable: r.target_table,
    targetId: r.target_id, createdAt: r.created_at, undoneAt: r.undone_at,
  }));
}

/** Undoes one change. `onlyGrant` limits it to changes that grant made (for the assistant's own undo tool). */
export async function undoChange(db: pg.ClientBase, actor: Actor, changeId: string, onlyGrant?: string): Promise<string> {
  const c = (await db.query(
    `SELECT * FROM assistant_changes WHERE id = $1 AND business_id = $2 AND ($3::uuid IS NULL OR grant_id = $3) FOR UPDATE`,
    [changeId, actor.businessId, onlyGrant ?? null],
  )).rows[0];
  if (!c) throw new CorrectionError("That change isn't in the list of assistant changes.");
  if (c.undone_at) throw new CorrectionError("That change was already undone.");
  const undo = c.undo as ChangeInput["undo"] & object;

  if (c.target_table === "payments" || c.target_table === "expenses") {
    if (undo.bankLineId) {
      await db.query(
        "UPDATE bank_transactions SET matched_expense_id = NULL WHERE id = $1 AND business_id = $2 AND matched_expense_id = $3",
        [undo.bankLineId, actor.businessId, c.target_id],
      );
    }
    const voided = (await db.query(`SELECT voided_at FROM ${c.target_table} WHERE id = $1 AND business_id = $2`, [c.target_id, actor.businessId])).rows[0];
    if (voided && !voided.voided_at) await voidRecord(db, actor.businessId, actor.userId, c.target_table, c.target_id, "Undone: entered by an assistant");
    // A payment recorded on an invoice: the invoice is owed that money again.
    if (c.target_table === "payments") {
      await db.query("UPDATE invoice_payments SET voided_at = now(), voided_by = $3 WHERE business_id = $1 AND payment_id = $2 AND voided_at IS NULL",
        [actor.businessId, c.target_id, actor.userId]);
    }
  } else if (c.target_table === "invoices") {
    // A draft is discarded; an issued invoice is voided and keeps its number.
    try {
      await voidInvoice(db, actor.businessId, c.target_id, "Undone: made by an assistant");
    } catch (e) {
      if (e instanceof InvoiceError) throw new CorrectionError(e.message);
      throw e;
    }
  } else if (c.target_table === "receipts") {
    await db.query("UPDATE receipts SET voided_at = now(), voided_by = $3 WHERE business_id = $1 AND id = $2 AND voided_at IS NULL",
      [actor.businessId, c.target_id, actor.userId]);
  } else if (undo.previousCategoryId) {
    await setCategory(db, actor.businessId, actor.userId, c.target_table, c.target_id, undo.previousCategoryId);
  } else {
    // It had no category of its own before: drop the assistant's override.
    await db.query(
      `UPDATE overrides SET superseded_at = now(), superseded_by = $4
        WHERE business_id = $1 AND record_table = $2 AND record_id = $3 AND field = 'category_id' AND superseded_at IS NULL`,
      [actor.businessId, c.target_table, c.target_id, actor.userId],
    );
  }
  const done = await db.query("UPDATE assistant_changes SET undone_at = now(), undone_by = $2 WHERE id = $1 AND undone_at IS NULL", [changeId, actor.userId]);
  if (done.rowCount !== 1) throw new CorrectionError("Your role can't undo assistant changes.");
  return c.summary as string;
}
