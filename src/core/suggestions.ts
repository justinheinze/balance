// Reading and settling stored AI suggestions. Kept apart from the code that
// makes suggestions, so the inbox and bank actions can use it without
// depending on any model call.
//
// Every function must run inside a transaction with the user's RLS context set.

import type pg from "pg";

/** Category picks below this confidence aren't shown. */
export const SHOW_FROM = 0.35;

export interface CategorySuggestion {
  suggestionId: string;
  categoryId: string;
  confidence: number;
}

/** Open category suggestions for these bank lines. */
export async function categorySuggestionsFor(db: pg.ClientBase, businessId: string, bankLineIds: string[]): Promise<Map<string, CategorySuggestion>> {
  if (bankLineIds.length === 0) return new Map();
  const { rows } = await db.query(
    `SELECT s.id, s.target_id, s.payload->>'categoryId' AS category_id, s.confidence
       FROM ai_suggestions s JOIN categories c ON c.id::text = s.payload->>'categoryId' AND c.archived_at IS NULL
      WHERE s.business_id = $1 AND s.kind = 'category' AND s.target_table = 'bank_transactions'
        AND s.target_id = ANY($2) AND s.status = 'pending' AND s.confidence >= $3`,
    [businessId, bankLineIds, SHOW_FROM],
  );
  return new Map(rows.map((r) => [r.target_id, { suggestionId: r.id, categoryId: r.category_id, confidence: Number(r.confidence) }]));
}

/**
 * Settles the open suggestion for a bank line once a person has acted on it:
 * accepted when they used the suggested category, rejected otherwise (a
 * different category, or setting the line aside).
 */
export async function settleCategorySuggestion(db: pg.ClientBase, businessId: string, bankLineId: string, usedCategoryId: string | null): Promise<void> {
  await db.query(
    `UPDATE ai_suggestions
        SET status = CASE WHEN payload->>'categoryId' = $3 THEN 'accepted'::ai_suggestion_status ELSE 'rejected'::ai_suggestion_status END,
            decided_by = app.current_user_id(), decided_at = now()
      WHERE business_id = $1 AND kind = 'category' AND target_table = 'bank_transactions' AND target_id = $2 AND status = 'pending'`,
    [businessId, bankLineId, usedCategoryId ?? ""],
  );
}
