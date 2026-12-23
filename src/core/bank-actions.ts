// What a person (or an auto-apply rule) can do with an open bank line:
// turn money out into an expense, turn money in into a client payment, or
// save a rule for next time. New records go through the same entry adapter
// and pipeline as the front-desk forms, with an entry id derived from the
// bank line, so doing it twice makes one record.
//
// Every function runs inside a transaction opened with ledger.tx().

import { createHash } from "node:crypto";
import type pg from "pg";
import type { Adapter, Connection } from "./adapter";
import type { Actor, Ledger } from "./ledger";
import { openBankLines, loadRules } from "./inbox";
import { firstMatch, normalizeText, RuleConditions, suggestVendorName } from "./rules";
import { settleCategorySuggestion } from "./suggestions";

export class BankActionError extends Error {}

/** A stable UUID (RFC 9562 version 8 layout) from a name, so one bank line always maps to one entry. */
export function entryIdFor(name: string): string {
  const h = createHash("sha256").update(name).digest("hex");
  const variant = ((parseInt(h[16]!, 16) & 0x3) | 0x8).toString(16);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-8${h.slice(13, 16)}-${variant}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

async function openLine(db: pg.ClientBase, businessId: string, id: string) {
  const { rows } = await db.query(
    `SELECT id, to_char(posted_on, 'YYYY-MM-DD') AS posted_on, description, amount_minor::bigint AS amount, account_id
       FROM bank_transactions
      WHERE id = $1 AND business_id = $2 AND voided_at IS NULL
        AND matched_payout_id IS NULL AND matched_expense_id IS NULL AND matched_payment_id IS NULL`,
    [id, businessId],
  );
  if (!rows[0]) throw new BankActionError("That bank line is already matched or no longer exists.");
  return { id: rows[0].id as string, postedOn: rows[0].posted_on as string, description: rows[0].description as string,
    amountMinor: Number(rows[0].amount), accountId: rows[0].account_id as string };
}

/** An existing vendor with this name (ignoring case and punctuation), or null. */
async function findVendor(db: pg.ClientBase, businessId: string, name: string): Promise<string | null> {
  const { rows } = await db.query(
    "SELECT id, display_name FROM parties WHERE business_id = $1 AND type = 'vendor' AND voided_at IS NULL",
    [businessId],
  );
  const want = normalizeText(name);
  return rows.find((r) => normalizeText(r.display_name) === want)?.id ?? null;
}

export interface BankActionDeps {
  ledger: Ledger;
  /** The entry adapter (manual entry) and its built-in connection. */
  entry: { adapter: Adapter; connection: Connection };
}

export async function expenseFromBankLine(
  db: pg.ClientBase, deps: BankActionDeps, actor: Actor, bankTransactionId: string,
  opts: {
    categoryId: string; vendorPartyId?: string | null; vendorName?: string;
    /** Several categories (a split), adding up to the money out. Defaults to one line in categoryId. */
    lines?: { categoryId: string; amountMinor: number }[];
    memo?: string;
  },
): Promise<string> {
  const line = await openLine(db, actor.businessId, bankTransactionId);
  if (line.amountMinor >= 0) throw new BankActionError("Only money out can become an expense.");
  const lines = opts.lines ?? [{ categoryId: opts.categoryId, amountMinor: -line.amountMinor }];
  if (lines.reduce((s, l) => s + l.amountMinor, 0) !== -line.amountMinor) throw new BankActionError("The categories don't add up to the bank line.");
  const vendorName = (opts.vendorName ?? "").trim() || suggestVendorName(line.description);
  const vendorId = opts.vendorPartyId ?? (await findVendor(db, actor.businessId, vendorName));
  const entryId = entryIdFor(`bank-expense:${line.id}`);
  const body = {
    entryType: "expense",
    entryId,
    incurredOn: line.postedOn,
    ...(vendorId ? { vendorRef: `db:${vendorId}` } : { vendor: { name: vendorName } }),
    paymentAccountId: line.accountId,
    ...(opts.memo ? { memo: opts.memo } : {}),
    lines,
  };
  const expenseId = await ingestEntry(db, deps, actor, body, "expense", entryId);
  const matched = await db.query(
    "UPDATE bank_transactions SET matched_expense_id = $3 WHERE id = $2 AND business_id = $1 AND matched_expense_id IS NULL",
    [actor.businessId, line.id, expenseId],
  );
  if (matched.rowCount !== 1) throw new BankActionError("Couldn't match the bank line to the new expense.");
  await settleCategorySuggestion(db, actor.businessId, line.id, opts.categoryId);
  return expenseId;
}

export async function paymentFromBankLine(
  db: pg.ClientBase, deps: BankActionDeps, actor: Actor, bankTransactionId: string,
  opts: { lines?: { categoryId: string; amountMinor: number }[] } = {},
): Promise<string> {
  const line = await openLine(db, actor.businessId, bankTransactionId);
  if (line.amountMinor <= 0) throw new BankActionError("Only money in can be a client payment.");
  if (opts.lines && opts.lines.reduce((s, l) => s + l.amountMinor, 0) !== line.amountMinor) {
    throw new BankActionError("The categories don't add up to the bank line.");
  }
  const entryId = entryIdFor(`bank-payment:${line.id}`);
  // Noon in UTC on the posting date keeps the payment on that calendar day in US time zones.
  const body = {
    entryType: "payment",
    entryId,
    occurredAt: `${line.postedOn}T17:00:00.000Z`,
    lines: opts.lines
      ? opts.lines.map((l) => ({ kind: "service", amountMinor: l.amountMinor, categoryId: l.categoryId }))
      : [{ kind: "service", amountMinor: line.amountMinor }],
    tenders: [{ tender: "transfer", amountMinor: line.amountMinor }],
  };
  const paymentId = await ingestEntry(db, deps, actor, body, "payment", entryId);
  const matched = await db.query(
    "UPDATE bank_transactions SET matched_payment_id = $3 WHERE id = $2 AND business_id = $1 AND matched_payment_id IS NULL",
    [actor.businessId, line.id, paymentId],
  );
  if (matched.rowCount !== 1) throw new BankActionError("Couldn't match the bank line to the new payment.");
  return paymentId;
}

async function ingestEntry(db: pg.ClientBase, deps: BankActionDeps, actor: Actor, body: unknown, type: "expense" | "payment", entryId: string) {
  const events = await deps.entry.adapter.handleWebhook!({ headers: {}, body, authenticatedUserId: actor.userId }, deps.entry.connection);
  const result = await deps.ledger.ingestIn(db as pg.PoolClient, actor, deps.entry.adapter, deps.entry.connection, events);
  if (result.failed.length) throw new BankActionError(result.failed[0]!.error);
  const rec = result.records.find((r) => r.type === type && r.externalId === entryId);
  if (rec) return rec.id;
  // Already created on an earlier tap: find it.
  const table = type === "expense" ? "expenses" : "payments";
  const { rows } = await db.query(`SELECT id FROM ${table} WHERE business_id = $1 AND source = $2 AND external_id = $3`, [
    actor.businessId, deps.entry.adapter.key, entryId,
  ]);
  if (!rows[0]) throw new BankActionError(`The ${type} wasn't saved.`);
  return rows[0].id as string;
}

export async function createRule(
  db: pg.ClientBase, businessId: string,
  r: { phrase: string; categoryId: string; vendorPartyId?: string | null; autoApply: boolean; direction?: "in" | "out"; accountId?: string },
): Promise<string> {
  const conditions = RuleConditions.safeParse({
    applies_to: "bank_transaction", description_contains: r.phrase, direction: r.direction ?? "out",
    ...(r.accountId ? { account_id: r.accountId } : {}),
  });
  if (!conditions.success) throw new BankActionError("Use at least two letters for the words to look for.");
  const name = `Description contains “${conditions.data.description_contains}”`;
  const { rows } = await db.query(
    `INSERT INTO categorization_rules (business_id, name, conditions, category_id, vendor_party_id, auto_apply)
     VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
    [businessId, name.slice(0, 120), conditions.data, r.categoryId, r.vendorPartyId ?? null, r.autoApply],
  );
  return rows[0].id;
}

/**
 * Applies auto-apply rules to open money-out lines: each match becomes an
 * expense in the rule's category, matched to its bank line. Returns how many.
 */
export async function applyAutoRules(db: pg.ClientBase, deps: BankActionDeps, actor: Actor): Promise<number> {
  const rules = (await loadRules(db, actor.businessId)).filter((r) => r.autoApply);
  if (rules.length === 0) return 0;
  let n = 0;
  for (const line of await openBankLines(db, actor.businessId, "out", 500)) {
    const rule = firstMatch(rules, line);
    if (!rule) continue;
    await db.query("SAVEPOINT auto_rule");
    try {
      await expenseFromBankLine(db, deps, actor, line.id, { categoryId: rule.categoryId, vendorPartyId: rule.vendorPartyId });
      await db.query("RELEASE SAVEPOINT auto_rule");
      n++;
    } catch {
      // Leave it in the inbox for a person instead.
      await db.query("ROLLBACK TO SAVEPOINT auto_rule");
      await db.query("RELEASE SAVEPOINT auto_rule");
    }
  }
  return n;
}
