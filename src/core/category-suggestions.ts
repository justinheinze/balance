// Suggests a category for bank lines that no rule catches. A "choose" model
// picks one of the business's own expense categories for each line, from its
// redacted description, amount and date, with examples of how the business
// sorted similar lines before. Each pick is stored as a suggestion; it only
// preselects the category in the review inbox, and the person still adds the
// expense. Choosing a different category, or setting the line aside, records
// that the suggestion was turned down, and it isn't offered again.

import type pg from "pg";
import type { ChooseRequest } from "./assist";
import { AssistanceError, whyUnavailable, withAi, type AiDeps } from "./assistance";
import { listCategories } from "./categories";
import { loadRules, openBankLines } from "./inbox";
import type { Actor } from "./ledger";
import { minorDigits } from "./money";
import { redactor } from "./redact";
import { firstMatch } from "./rules";
import { SHOW_FROM } from "./suggestions";

export const CATEGORY_PROMPT_VERSION = "category-1";
const BATCH = 20;
const EXAMPLES = 40;

/** Bank lines that could get a suggestion: money out, open, no rule, never suggested before. */
async function linesToSuggest(db: pg.ClientBase, businessId: string, max: number) {
  const rules = await loadRules(db, businessId);
  const open = (await openBankLines(db, businessId, "out", 200))
    .filter((t) => !firstMatch(rules, { description: t.description, amountMinor: t.amountMinor, accountId: t.accountId }));
  if (open.length === 0) return [];
  const done = new Set((await db.query(
    `SELECT target_id FROM ai_suggestions WHERE business_id = $1 AND kind = 'category' AND target_table = 'bank_transactions'
        AND target_id = ANY($2) AND status <> 'superseded'`,
    [businessId, open.map((t) => t.id)],
  )).rows.map((r) => r.target_id));
  return open.filter((t) => !done.has(t.id)).slice(0, max);
}

/** How many open lines a "Suggest categories" press would look at. */
export async function linesWaitingForSuggestions(db: pg.ClientBase, businessId: string): Promise<number> {
  return (await linesToSuggest(db, businessId, 200)).length;
}

export async function suggestCategories(deps: AiDeps, actor: Actor, opts: { max?: number } = {}): Promise<{ suggested: number; looked: number }> {
  const prep = await deps.ledger.tx(actor, async (db) => {
    const why = await whyUnavailable(db, deps.adapters, actor.businessId, "categories", "choose");
    if (why) throw new AssistanceError(why.message);
    const lines = await linesToSuggest(db, actor.businessId, opts.max ?? 40);
    const categories = (await listCategories(db, actor.businessId)).filter((c) => c.type === "expense");
    const currency = (await db.query("SELECT currency FROM businesses WHERE id = $1", [actor.businessId])).rows[0].currency as string;
    const clients = (await db.query("SELECT id, display_name FROM parties WHERE business_id = $1 AND type = 'client'", [actor.businessId])).rows;
    const accounts = (await db.query("SELECT nickname FROM accounts WHERE business_id = $1 AND nickname IS NOT NULL", [actor.businessId])).rows;
    // How the business sorted lines before: description -> category, newest first.
    const examples = (await db.query(
      `SELECT DISTINCT ON (t.description) t.description, c.name AS category
         FROM bank_transactions t
         JOIN effective_expense_lines l ON l.expense_id = t.matched_expense_id
         JOIN categories c ON c.id = l.category_id
        WHERE t.business_id = $1 AND t.voided_at IS NULL AND t.matched_expense_id IS NOT NULL
        ORDER BY t.description, t.posted_on DESC
        LIMIT $2`,
      [actor.businessId, EXAMPLES],
    )).rows;
    return {
      lines, categories, currency, examples,
      redact: redactor({ clients: clients.map((c) => ({ id: c.id, name: c.display_name })), accountNicknames: accounts.map((a) => a.nickname) }),
    };
  });
  if (prep.lines.length === 0 || prep.categories.length === 0) return { suggested: 0, looked: 0 };

  const digits = minorDigits(prep.currency);
  const options = {
    ...Object.fromEntries(prep.categories.map((c, i) => [`c${i + 1}`, c.taxLineLabel ? `${c.name} (tax line: ${c.taxLineLabel})` : c.name])),
    unsure: "None of these clearly fits",
  };
  const examples = prep.examples.map((e) => ({ description: prep.redact(e.description), category: e.category }));
  let suggested = 0;

  for (let i = 0; i < prep.lines.length; i += BATCH) {
    const batch = prep.lines.slice(i, i + BATCH);
    const req: ChooseRequest = {
      state: { business: "A small wellness business", currency: prep.currency, how_they_sorted_before: examples },
      questions: Object.fromEntries(batch.map((t, j) => [`l${j + 1}`, {
        instructions: `Which expense category fits this bank line? "${prep.redact(t.description)}", ${(-t.amountMinor / 10 ** digits).toFixed(digits)} ${prep.currency} on ${t.postedOn}.`,
        options,
      }])),
    };
    const res = await withAi(deps, actor, "categories", "choose", async (a, k) => ({ ...(await a.choose!(k, req)), adapter: a.key }));
    await deps.ledger.tx(actor, async (db) => {
      for (const [j, t] of batch.entries()) {
        const ans = res.answers[`l${j + 1}`];
        if (!ans) continue;
        // Every answer is kept, even "unsure", so the same line isn't asked about again. Only confident ones are shown.
        const cat = ans.choice === "unsure" ? undefined : prep.categories[Number(ans.choice.slice(1)) - 1];
        const ins = await db.query(
          `INSERT INTO ai_suggestions (business_id, kind, target_table, target_id, payload, confidence, reason, adapter_key, model, prompt_version)
           VALUES ($1, 'category', 'bank_transactions', $2, $3, $4, $5, $6, $7, $8)
           ON CONFLICT (business_id, kind, target_table, target_id) WHERE status = 'pending' AND target_id IS NOT NULL DO NOTHING`,
          [actor.businessId, t.id, cat ? { categoryId: cat.id, categoryName: cat.name } : { categoryId: null }, cat ? ans.confidence : 0,
            "From the line's description and how similar lines were sorted.", res.adapter, res.usage.model, CATEGORY_PROMPT_VERSION],
        );
        if (cat && ans.confidence >= SHOW_FROM) suggested += ins.rowCount ?? 0;
      }
    });
  }
  return { suggested, looked: prep.lines.length };
}
