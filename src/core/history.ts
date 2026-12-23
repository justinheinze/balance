// Bringing in history from another program (an older bookkeeping or personal
// finance app). Adapters that declare `history` turn each transaction in an
// uploaded file into a HistoryEntry. This module, which knows no file format
// or program, then:
//
//   1. summarizes the files: the accounts in them and every category used,
//      with a guess at the matching Balance category (summarizeHistory);
//   2. after the person confirms, records each imported bank line the way
//      they chose: an expense or client payment matched to the line, a line
//      set aside as a transfer, owner draw or not business, or left in the
//      inbox to sort (recordHistory).
//
// The person's choices are saved on the business's history connection, so a
// second file uses them again and nothing is asked twice.

import type pg from "pg";
import { z } from "zod";
import { minor } from "./canonical";
import { expenseFromBankLine, paymentFromBankLine, type BankActionDeps } from "./bank-actions";
import { dismiss, type DismissReason } from "./inbox";
import type { Actor } from "./ledger";

export const HISTORY_ACCOUNT_TYPES = ["checking", "savings", "credit_card", "cash_drawer", "other"] as const;
export type HistoryAccountType = (typeof HISTORY_ACCOUNT_TYPES)[number];

const text = z.string().trim().min(1).max(200);

/** One category's share of a transaction. A transfer names the other account instead of a category. */
export const HistoryPart = z.object({
  category: text.optional(),
  transferAccount: text.optional(),
  memo: text.optional(),
  amountMinor: minor,
});
export type HistoryPart = z.infer<typeof HistoryPart>;

/** What a history adapter's parseFile stores as each raw event's payload. */
export const HistoryEntry = z.object({
  account: z.object({
    /** Stable within the business: the same account in a later file has the same key. */
    key: z.string().min(1).max(120),
    name: text,
    type: z.enum(HISTORY_ACCOUNT_TYPES),
  }),
  postedOn: z.iso.date(),
  amountMinor: minor, // + money in, - money out
  payee: text.optional(),
  memo: text.optional(),
  number: z.string().trim().max(20).optional(),
  category: text.optional(),
  transferAccount: text.optional(),
  splits: z.array(HistoryPart).default([]),
});
export type HistoryEntry = z.infer<typeof HistoryEntry>;

/**
 * What to do with a category from the other program:
 *   leave         stays in the inbox for a person to sort
 *   transfer      money moved between the business's own accounts
 *   owner_draw    the owner taking money out or putting it in
 *   not_business  personal spending or income, set aside
 *   cat:<uuid>    an expense or income in that Balance category
 */
export const HistoryChoice = z.union([
  z.enum(["leave", "transfer", "owner_draw", "not_business"]),
  z.string().regex(/^cat:[0-9a-f-]{36}$/),
]);
export type HistoryChoice = z.infer<typeof HistoryChoice>;

export const HistorySettings = z.object({
  /** Account key from the files to a Balance account id. Accounts not listed are left out. */
  accountMap: z.record(z.string(), z.uuid()).default({}),
  /** Category key (see categoryKey) to the person's choice. */
  categoryMap: z.record(z.string(), HistoryChoice).default({}),
});
export type HistorySettings = z.infer<typeof HistorySettings>;

/** The key a part's category is stored under: "c:<name>", "t:<other account>" or "none". */
export function categoryKey(p: { category?: string; transferAccount?: string }): string {
  if (p.transferAccount) return `t:${p.transferAccount.toLowerCase()}`;
  if (p.category) return `c:${p.category.toLowerCase()}`;
  return "none";
}

export function partsOf(e: HistoryEntry): HistoryPart[] {
  return e.splits.length ? e.splits : [{ category: e.category, transferAccount: e.transferAccount, amountMinor: e.amountMinor }];
}

// ---------------------------------------------------------------------------
// 1. Summary and guesses
// ---------------------------------------------------------------------------

export interface HistoryAccountSummary {
  key: string;
  name: string;
  type: HistoryAccountType;
  rows: number;
  firstOn: string;
  lastOn: string;
}

export interface HistoryCategorySummary {
  key: string;
  /** As the other program wrote it, e.g. "Bills:Telephone" or "Transfer: Savings". */
  label: string;
  transfer: boolean;
  rows: number;
  inMinor: number;
  outMinor: number;
}

export interface HistorySummary {
  rows: number;
  accounts: HistoryAccountSummary[];
  categories: HistoryCategorySummary[];
}

export function summarizeHistory(entries: HistoryEntry[]): HistorySummary {
  const accounts = new Map<string, HistoryAccountSummary>();
  const categories = new Map<string, HistoryCategorySummary>();
  for (const e of entries) {
    const a = accounts.get(e.account.key);
    if (!a) accounts.set(e.account.key, { ...e.account, rows: 1, firstOn: e.postedOn, lastOn: e.postedOn });
    else {
      a.rows++;
      if (e.postedOn < a.firstOn) a.firstOn = e.postedOn;
      if (e.postedOn > a.lastOn) a.lastOn = e.postedOn;
    }
    for (const p of partsOf(e)) {
      const key = categoryKey(p);
      let c = categories.get(key);
      if (!c) {
        const label = p.transferAccount ? `Transfer: ${p.transferAccount}` : p.category ?? "No category";
        c = { key, label, transfer: Boolean(p.transferAccount), rows: 0, inMinor: 0, outMinor: 0 };
        categories.set(key, c);
      }
      c.rows++;
      if (p.amountMinor > 0) c.inMinor += p.amountMinor;
      else c.outMinor -= p.amountMinor;
    }
  }
  return {
    rows: entries.length,
    accounts: [...accounts.values()].sort((x, y) => x.name.localeCompare(y.name)),
    categories: [...categories.values()].sort((x, y) => Number(x.transfer) - Number(y.transfer) || x.label.localeCompare(y.label)),
  };
}

export interface CategoryOption {
  id: string;
  name: string;
  type: "income" | "expense" | "asset" | "liability" | "equity";
}

// Common names in personal finance programs, in order. Each points at words
// in the business's own category names, so renamed categories still match.
const SPENDING: [RegExp, RegExp][] = [
  [/auto|car\b|vehicle|gasoline|\bgas\b|fuel|parking|tolls?\b|mileage/, /vehicle/],
  [/tele?phone|\bcell|mobile|internet|cable|broadband/, /phone/],
  [/electric|utilit|water|sewer|trash|garbage|heating/, /^utilities/],
  [/card processing|merchant|processing fee/, /card processing/],
  [/bank charge|bank fee|service charge|overdraft|atm fee/, /bank fees/],
  [/interest (exp|paid)|loan interest|finance charge/, /^interest/],
  [/advertis|marketing|promotion/, /advertis/],
  [/software|subscription|computer|web ?host|domain/, /software/],
  [/office|postage|stationery|printing/, /office supplies/],
  [/accounting|legal|attorney|bookkeep|tax prep|professional/, /accounting and legal/],
  [/insurance/, /insurance/],
  [/\brent\b|lease/, /^rent$/],
  [/repair|maintenance/, /repairs/],
  [/licen[cs]e|permit|dues/, /licenses/],
  [/meal|dining/, /meals/],
  [/travel|airfare|lodging|hotel/, /^travel/],
  [/education|training|seminar|conference|continuing/, /education|training|certification|classes/],
  [/laundry|linen|towel/, /laundry|linens|towels/],
  [/cleaning|janitor/, /cleaning/],
  [/contract/, /contract/],
  [/wages|payroll/, /^wages/],
  [/equipment/, /equipment purchases/],
  [/estimated tax/, /estimated tax/],
  [/suppl(y|ies)/, /^(?!office).*supplies/],
];
const PERSONAL_SPENDING = /grocer|household|clothing|personal|child|kids|pets?\b|entertainment|recreation|vacation|hobb|gifts?\b|charit|donation|mortgage|homeowner|renter|home (repair|improvement)|health|medical|dental|doctor|pharmacy|tuition|leisure|alcohol|tobacco|income tax|federal tax|state tax/;
// "Gift certificates" and "gift cards" are sales, not presents.
const PERSONAL_INCOME = /salary|wages|paycheck|bonus|tax refund|\bgifts?\b(?! (cards?|certificates?))|child support|alimony|pension|social security|unemployment/;
// Whole words: "homeowner" and "withdrawal" are not the owner's draw.
const OWNER = /\bowner|\bdraws?\b|\b(capital|owner'?s?) contributions?\b/;
const BUSINESS_INCOME = /sales|service|client|business income|fees|gross receipts|revenue|session|treatment|massage|hair|class/;

/** A guess at what to do with one of the other program's categories. The person always confirms. */
export function guessChoice(c: HistoryCategorySummary, options: CategoryOption[]): HistoryChoice {
  if (c.transfer) return "transfer";
  if (c.key === "none") return "leave";
  const full = c.label.toLowerCase();
  const leaf = full.split(":").pop()!.trim();
  const named = options.find((o) => o.name.toLowerCase() === leaf || o.name.toLowerCase() === full);
  if (named) return `cat:${named.id}`;

  const business = /^business\b/.test(full) || /\b(clients?|customers?)\b/.test(full);
  const words = full.replace(/^business( expenses?| income)?\s*:?\s*/, "");
  if (OWNER.test(words)) return "owner_draw";
  const find = (re: RegExp, types: CategoryOption["type"][]) => options.find((o) => types.includes(o.type) && re.test(o.name.toLowerCase()));

  if (c.inMinor > c.outMinor) {
    if (!business && PERSONAL_INCOME.test(words)) return "not_business";
    if (business || BUSINESS_INCOME.test(words)) {
      const first = options.find((o) => o.type === "income");
      if (first) return `cat:${first.id}`;
    }
    if (/interest|dividend|other income|misc/.test(words)) {
      const other = find(/other income/, ["income"]);
      if (other) return `cat:${other.id}`;
    }
    return "leave";
  }
  const known = SPENDING.filter(([money]) => money.test(words));
  // A name that reads as both personal and business ("Meals & Entertainment",
  // "Insurance:Health") is the person's call.
  if (!business && PERSONAL_SPENDING.test(words)) return known.length ? "leave" : "not_business";
  for (const [, balance] of known) {
    const hit = find(balance, ["expense", "asset", "equity", "liability"]);
    if (hit) return `cat:${hit.id}`;
  }
  return "leave";
}

// ---------------------------------------------------------------------------
// 2. Recording imported lines
// ---------------------------------------------------------------------------

export type LinePlan =
  | { kind: "expense"; lines: { categoryId: string; amountMinor: number }[] }
  | { kind: "payment"; lines: { categoryId: string; amountMinor: number }[] }
  | { kind: "set_aside"; reason: DismissReason }
  | { kind: "leave" };

/**
 * What to do with one imported line, from the person's choices. Anything that
 * isn't clear-cut (a split that mixes business and personal, money in under an
 * expense category, parts that don't add up) is left for a person.
 */
export function planLine(e: HistoryEntry, map: HistorySettings["categoryMap"], types: Map<string, CategoryOption["type"]>): LinePlan {
  const parts = partsOf(e);
  if (parts.length > 20) return { kind: "leave" };
  if (parts.reduce((s, p) => s + p.amountMinor, 0) !== e.amountMinor || e.amountMinor === 0) return { kind: "leave" };
  const choices = parts.map((p) => map[categoryKey(p)] ?? (p.transferAccount ? "transfer" : "leave"));
  if (choices.includes("leave")) return { kind: "leave" };

  const special = choices.filter((c) => !c.startsWith("cat:"));
  if (special.length) {
    if (special.length !== choices.length || new Set(special).size !== 1) return { kind: "leave" };
    const reason: DismissReason =
      special[0] === "transfer" ? "transfer" : special[0] === "owner_draw" ? "owner_draw" : e.amountMinor < 0 ? "not_expense" : "not_income";
    return { kind: "set_aside", reason };
  }

  const lines = parts.map((p, i) => ({ categoryId: choices[i]!.slice(4), amountMinor: p.amountMinor }));
  if (lines.some((l) => !types.has(l.categoryId))) return { kind: "leave" };
  if (e.amountMinor < 0 && lines.every((l) => l.amountMinor < 0 && types.get(l.categoryId) !== "income")) {
    return { kind: "expense", lines: lines.map((l) => ({ ...l, amountMinor: -l.amountMinor })) };
  }
  if (e.amountMinor > 0 && lines.every((l) => l.amountMinor > 0 && types.get(l.categoryId) === "income")) {
    return { kind: "payment", lines };
  }
  return { kind: "leave" };
}

export interface RecordProgress {
  checked: number;
  expenses: number;
  payments: number;
  setAside: number;
  left: number;
  /** Pass back to continue; null when every imported line has been looked at. */
  next: string | null;
}

export const BATCH = 150;

/**
 * Records one batch of open lines imported through this history connection,
 * after the bank line id `after`. Each line gets its own savepoint: one that
 * can't be recorded stays in the inbox and the rest go ahead. Safe to run
 * again: a line already matched or set aside isn't open any more.
 */
export async function recordHistory(
  db: pg.ClientBase, deps: BankActionDeps, actor: Actor, connection: { id: string; settings: unknown }, after: string | null, limit = BATCH,
): Promise<RecordProgress> {
  const settings = HistorySettings.parse(connection.settings ?? {});
  const types = new Map<string, CategoryOption["type"]>(
    (await db.query("SELECT id, type FROM categories WHERE business_id = $1 AND archived_at IS NULL", [actor.businessId])).rows.map(
      (r) => [r.id as string, r.type as CategoryOption["type"]],
    ),
  );
  const { rows } = await db.query(
    `SELECT t.id, r.payload
       FROM bank_transactions t
       JOIN raw_events r ON r.business_id = t.business_id AND r.id = t.raw_event_id
      WHERE t.business_id = $1 AND t.source = $2 AND t.voided_at IS NULL
        AND t.matched_payout_id IS NULL AND t.matched_expense_id IS NULL AND t.matched_payment_id IS NULL
        AND NOT EXISTS (SELECT 1 FROM review_dismissals d WHERE d.business_id = $1 AND d.kind = 'bank_line'
                         AND d.record_id = t.id AND d.undone_at IS NULL)
        AND ($3::uuid IS NULL OR t.id > $3::uuid)
      ORDER BY t.id
      LIMIT $4`,
    [actor.businessId, `history:${connection.id}`, after, limit],
  );
  const out: RecordProgress = { checked: rows.length, expenses: 0, payments: 0, setAside: 0, left: 0, next: rows.length === limit ? rows.at(-1)!.id : null };
  for (const row of rows) {
    const entry = HistoryEntry.safeParse(row.payload);
    const plan = entry.success ? planLine(entry.data, settings.categoryMap, types) : ({ kind: "leave" } as const);
    if (plan.kind === "leave") {
      out.left++;
      continue;
    }
    await db.query("SAVEPOINT history_line");
    try {
      if (plan.kind === "expense") {
        const was = [...new Set(partsOf(entry.data!).map((p) => p.category).filter(Boolean))].join(", ");
        await expenseFromBankLine(db, deps, actor, row.id, {
          categoryId: plan.lines[0]!.categoryId, lines: plan.lines, vendorName: entry.data!.payee?.slice(0, 120),
          // What the other program called it, so the original classification can still be read.
          ...(was ? { memo: `Imported as: ${was}`.slice(0, 140) } : {}),
        });
        out.expenses++;
      } else if (plan.kind === "payment") {
        await paymentFromBankLine(db, deps, actor, row.id, { lines: plan.lines });
        out.payments++;
      } else {
        await dismiss(db, actor.businessId, entry.data!.amountMinor < 0 ? "money_out" : "money_in", row.id, plan.reason);
        out.setAside++;
      }
      await db.query("RELEASE SAVEPOINT history_line");
    } catch {
      await db.query("ROLLBACK TO SAVEPOINT history_line");
      await db.query("RELEASE SAVEPOINT history_line");
      out.left++;
    }
  }
  return out;
}
