// The books as double entries.
//
// Every record two pans keeps already has two sides. A payment is income (or
// tips owed, or sales tax collected) on one side and money on the other. An
// expense is a cost on one side and the bank or card it was paid from on the
// other. This module reads the records that way: each one becomes a dated
// entry whose debits equal its credits. Nothing is stored for it. The same
// read that builds the profit and loss (src/core/reports/pnl.ts) supplies the
// income and expense side, so the two reports cannot disagree, and the
// business's cash or accrual setting applies to both in the same way.
//
// Where the money side goes:
//   payment     the bank account, when the payment was matched to a bank
//               line; otherwise cash goes to cash on hand and the rest to
//               "Payments not deposited yet", which a deposit later empties
//               into the bank
//   refund, fee out of "Payments not deposited yet" (processors take both out
//               of what they deposit); a cash refund comes out of the cash
//   deposit     from "Payments not deposited yet" into its bank account
//   expense     the account it was paid from; with none chosen, "Not
//               assigned to an account", so the gap shows instead of hiding
//   invoice     (accrual) "Owed by clients on invoices" until it's paid or
//               written off
//   gift card, package, subscription paid ahead
//               (accrual) held as owed until it's used, as on the P&L
//   item        "Items on hand, at cost" from the day it came in until it
//               leaves: cost of goods when sold, donated or lost, the
//               owner's own when kept
//   business-use share
//               the part of an expense that isn't the business's is the
//               owner's, not a cost
//
// On top of those come the entries a person posts (journal_entries): opening
// balances, and whatever an accountant adjusts by hand.
//
// Amounts are integer cents. Must run inside a transaction with the user's
// RLS context set.

import type pg from "pg";
import { z } from "zod";
import { atOnce } from "./ahead";
import { INVOICE_PAYMENTS, PAID_AHEAD, PERSONAL_SALES, pnlLedger, type DateRange, type PnlEntry } from "./reports/pnl";

export type AccountKind = "asset" | "liability" | "equity" | "income" | "expense";

/** Accounts two pans keeps itself: no category or bank account stands for them. */
export const SYSTEM_ACCOUNTS = {
  cash: { name: "Cash on hand", kind: "asset", sort: 10, help: "Cash taken in sales, less cash refunded. Post a journal entry when cash is deposited at the bank or taken out." },
  on_the_way: { name: "Payments not deposited yet", kind: "asset", sort: 20, help: "Card, check and transfer payments, and sales through stores, that no deposit has carried to a bank account yet." },
  unassigned: { name: "Not assigned to an account", kind: "asset", sort: 30, help: "Expenses with no account chosen, and deposits with no bank account. Choose an account on them and this empties." },
  receivable: { name: "Owed by clients on invoices", kind: "asset", sort: 40, help: "Invoices issued and not yet paid or written off. Accrual basis only." },
  inventory: { name: "Items on hand, at cost", kind: "asset", sort: 50, help: "What the items still on hand cost." },
  gift_cards: { name: "Gift cards outstanding", kind: "liability", sort: 620, help: "Gift cards sold and not yet spent. Accrual basis only." },
  packages: { name: "Packages unredeemed", kind: "liability", sort: 630, help: "Packages and memberships sold and not yet used. Accrual basis only." },
  paid_ahead: { name: "Paid ahead by subscribers", kind: "liability", sort: 690, help: "Subscriptions paid for several months at once, not yet counted as income. Accrual basis only." },
  opening: { name: "Opening balances", kind: "equity", sort: 790, help: "What the accounts held on the day the books start." },
  owner: { name: "Owner: personal share and personal sales", kind: "equity", sort: 830, help: "The personal share of expenses, items kept for personal use, and the owner's own things sold on a business account." },
  corrections: { name: "Balance corrections", kind: "equity", sort: 840, help: "Corrections recorded on gift card and package balances." },
} as const satisfies Record<string, { name: string; kind: AccountKind; sort: number; help: string }>;
export type SystemAccount = keyof typeof SYSTEM_ACCOUNTS;
/** The ones a person can post a journal line to (the same list as the journal_lines check). */
export const POSTABLE_SYSTEM: readonly SystemAccount[] = ["opening", "cash", "on_the_way", "unassigned", "receivable", "inventory", "paid_ahead", "owner", "corrections"];

export interface LedgerAccount {
  /** c:<category>, a:<bank or card account>, s:<system account>, or i:/x:/h: for a report row with no account of its own. */
  key: string;
  name: string;
  kind: AccountKind;
  sort: number;
  help?: string;
  /** A bank or card account: what the bank's own page said it held, when someone has entered that. */
  stated?: { amountMinor: number; on: string };
}

export interface JournalLine {
  account: string;
  debitMinor: number;
  creditMinor: number;
  description: string;
}

export type JournalSource = PnlEntry["source"]["type"] | "payout";

export interface JournalEntry {
  key: string;
  /** YYYY-MM-DD in the business's time zone. */
  date: string;
  source: { type: JournalSource; id: string };
  description: string;
  lines: JournalLine[];
  /** Posted by a person, so it can be voided. */
  manual?: { opening: boolean };
}

export interface Journal {
  from: string;
  to: string;
  currency: string;
  basis: "cash" | "accrual";
  fiscalYearStartMonth: number;
  accounts: Map<string, LedgerAccount>;
  entries: JournalEntry[];
}

/** The first day any business could have books from. A balance is everything since then. */
export const BOOKS_START = "1900-01-01";

const MONEY_KIND: Record<string, { kind: AccountKind; sort: number }> = {
  checking: { kind: "asset", sort: 1 }, savings: { kind: "asset", sort: 2 }, cash_drawer: { kind: "asset", sort: 3 },
  processor_balance: { kind: "asset", sort: 4 }, other: { kind: "asset", sort: 5 }, credit_card: { kind: "liability", sort: 500 },
};

/** Every entry dated in the range (`to` is exclusive), each one balanced. */
export async function journal(db: pg.ClientBase, businessId: string, range: DateRange): Promise<Journal> {
  const params = [businessId, range.from, range.to];
  const [loaded, biz, money, defaults, tenders, bankMatched, refundTenders, expenseAccounts, payouts, adjustments, items, posted] = await atOnce(db, [
    () => pnlLedger(db, businessId, range),
    () => db.query("SELECT fiscal_year_start_month FROM businesses WHERE id = $1", [businessId]),
    () => db.query(
      "SELECT id, type::text AS type, nickname, last_four, archived_at, balance_minor::bigint AS balance, to_char(balance_on, 'YYYY-MM-DD') AS balance_on FROM accounts WHERE business_id = $1",
      [businessId],
    ),
    () => db.query(
      `SELECT 'gift_cards' AS what, d.category_id AS id FROM category_defaults d JOIN categories c ON c.id = d.category_id
        WHERE d.business_id = $1 AND d.purpose = 'payment_line:gift_card_sale' AND c.type = 'liability'
       UNION ALL
       SELECT 'packages', d.category_id FROM category_defaults d JOIN categories c ON c.id = d.category_id
        WHERE d.business_id = $1 AND d.purpose = 'payment_line:package_sale' AND c.type = 'liability'
       UNION ALL
       SELECT 'purchases', c.id FROM categories c WHERE c.business_id = $1 AND c.template_key = 'asset_inventory' AND c.type = 'asset'`,
      [businessId],
    ),
    // Gift card and cash tenders of payments in the period (a day either side, so no time zone can drop one).
    () => db.query(
      `SELECT t.payment_id, t.tender::text AS tender, sum(t.amount_minor)::bigint AS amount
         FROM payment_tenders t JOIN payments p ON p.id = t.payment_id
        WHERE t.business_id = $1 AND t.tender IN ('gift_card', 'cash') AND t.voided_at IS NULL
          AND p.occurred_at >= $2::date - 1 AND p.occurred_at < $3::date + 1
        GROUP BY 1, 2`,
      params,
    ),
    () => db.query(
      "SELECT matched_payment_id AS payment_id, account_id FROM bank_transactions WHERE business_id = $1 AND matched_payment_id IS NOT NULL AND voided_at IS NULL",
      [businessId],
    ),
    () => db.query(
      `SELECT id, tender::text AS tender FROM refunds
        WHERE business_id = $1 AND tender IN ('gift_card', 'cash') AND voided_at IS NULL AND occurred_at >= $2::date - 1 AND occurred_at < $3::date + 1`,
      params,
    ),
    () => db.query(
      "SELECT id, payment_account_id FROM expenses WHERE business_id = $1 AND payment_account_id IS NOT NULL AND incurred_on >= $2::date AND incurred_on < $3::date",
      params,
    ),
    () => db.query(
      `SELECT o.id, to_char(o.arrival_on, 'YYYY-MM-DD') AS date, o.net_minor::bigint AS net,
              coalesce(o.destination_account_id,
                       (SELECT b.account_id FROM bank_transactions b WHERE b.matched_payout_id = o.id AND b.voided_at IS NULL LIMIT 1)) AS account_id
         FROM payouts o
        WHERE o.business_id = $1 AND o.voided_at IS NULL AND o.status <> 'failed' AND o.net_minor <> 0
          AND o.arrival_on >= $2::date AND o.arrival_on < $3::date
        ORDER BY o.arrival_on, o.created_at`,
      params,
    ),
    () => db.query(
      `SELECT id, kind::text AS kind, reason::text AS reason, amount_minor::bigint AS amount, to_char(occurred_on, 'YYYY-MM-DD') AS date, note
         FROM liability_adjustments
        WHERE business_id = $1 AND voided_at IS NULL AND occurred_on >= $2::date AND occurred_on < $3::date
        ORDER BY occurred_on, created_at`,
      params,
    ),
    () => db.query(
      `SELECT id, name, cost_minor::bigint AS cost, status::text AS status,
              to_char(acquired_on, 'YYYY-MM-DD') AS acquired, to_char(left_on, 'YYYY-MM-DD') AS left
         FROM items
        WHERE business_id = $1 AND voided_at IS NULL AND NOT personal AND cost_minor > 0
          AND ((acquired_on >= $2::date AND acquired_on < $3::date) OR (status = 'kept' AND left_on >= $2::date AND left_on < $3::date))
        ORDER BY acquired_on, name`,
      params,
    ),
    () => db.query(
      `SELECT e.id, to_char(e.entry_on, 'YYYY-MM-DD') AS date, e.memo, e.opening, l.category_id, l.account_id, l.system_account,
              l.debit_minor::bigint AS debit, l.credit_minor::bigint AS credit, l.note
         FROM journal_entries e JOIN journal_lines l ON l.entry_id = e.id
        WHERE e.business_id = $1 AND e.voided_at IS NULL AND e.entry_on >= $2::date AND e.entry_on < $3::date
        ORDER BY e.entry_on, e.created_at, e.id, l.position`,
      params,
    ),
  ]);

  const accrual = loaded.s.accounting_basis === "accrual";
  const accounts = new Map<string, LedgerAccount>();
  const put = (a: LedgerAccount) => (accounts.has(a.key) ? a.key : (accounts.set(a.key, a), a.key));
  const sys = (name: SystemAccount) => put({ key: `s:${name}`, ...SYSTEM_ACCOUNTS[name] });
  const bank = new Map(money.rows.map((r) => [r.id as string, r]));
  const moneyAccount = (id: string | null | undefined) => {
    const r = id ? bank.get(id) : undefined;
    if (!r) return sys("unassigned");
    const m = MONEY_KIND[r.type as string] ?? MONEY_KIND.other!;
    return put({
      key: `a:${r.id}`, name: r.last_four ? `${r.nickname} (ends ${r.last_four})` : (r.nickname as string), ...m,
      ...(r.balance_on ? { stated: { amountMinor: Number(r.balance), on: r.balance_on as string } } : {}),
    });
  };
  // Cash goes to the business's cash drawer account when it keeps exactly one, and to "Cash on hand" otherwise.
  const drawers = money.rows.filter((r) => r.type === "cash_drawer" && !r.archived_at);
  const cash = () => (drawers.length === 1 ? moneyAccount(drawers[0]!.id as string) : sys("cash"));
  const BALANCE_SHEET = new Set(["asset", "liability", "equity"]);
  // A category is one account, in the part of the books its type says. Where a
  // report row puts a category somewhere its type doesn't (a payment line filed
  // under an expense category is held off the P&L), the row gets an account of
  // its own, so the income and expense accounts add up to the P&L exactly.
  const categoryAccount = (id: string, role: "income" | "expense" | "held") => {
    const c = loaded.cats.get(id);
    const name = c?.name ?? "Unknown category";
    const sort = c?.sort_order ?? 9000;
    if (role === "held") {
      return c && BALANCE_SHEET.has(c.type)
        ? put({ key: `c:${id}`, name, kind: c.type as AccountKind, sort })
        : put({ key: `h:${id}`, name: `${name} (not on the profit and loss)`, kind: "equity", sort: 850 });
    }
    return c?.type === role ? put({ key: `c:${id}`, name, kind: role, sort }) : put({ key: `${role === "income" ? "i" : "x"}:${id}`, name, kind: role, sort });
  };
  const named = (prefix: "i" | "x" | "h", name: string, kind: AccountKind) => put({ key: `${prefix}:${name}`, name, kind, sort: kind === "equity" ? 850 : 9000 });
  const pnlSide = (e: PnlEntry): string => {
    if (e.section === "income") return e.categoryId ? categoryAccount(e.categoryId, "income") : named("i", e.name, "income");
    if (e.section === "expenses") return e.categoryId ? categoryAccount(e.categoryId, "expense") : named("x", e.name, "expense");
    if (e.categoryId) return categoryAccount(e.categoryId, "held");
    if (e.name === INVOICE_PAYMENTS) return sys("receivable");
    if (e.name === PAID_AHEAD) return sys("paid_ahead");
    if (e.name === PERSONAL_SALES) return sys("owner");
    return named("h", e.name, "equity");
  };

  const held = new Map(defaults.rows.map((r) => [r.what as string, r.id as string]));
  const giftCards = () => (held.has("gift_cards") ? categoryAccount(held.get("gift_cards")!, "held") : sys("gift_cards"));
  const packages = () => (held.has("packages") ? categoryAccount(held.get("packages")!, "held") : sys("packages"));
  // What's left of each payment's gift card and cash tenders to place.
  const tendered = new Map<string, { gift_card: number; cash: number }>();
  for (const r of tenders.rows) {
    const t = tendered.get(r.payment_id as string) ?? { gift_card: 0, cash: 0 };
    t[r.tender as "gift_card" | "cash"] += Number(r.amount);
    tendered.set(r.payment_id as string, t);
  }
  const paidToBank = new Map(bankMatched.rows.map((r) => [r.payment_id as string, r.account_id as string]));
  const refundTender = new Map(refundTenders.rows.map((r) => [r.id as string, r.tender as string]));
  const paidFrom = new Map(expenseAccounts.rows.map((r) => [r.id as string, r.payment_account_id as string]));
  const adjustmentKind = new Map(adjustments.rows.map((r) => [r.id as string, r.kind as string]));

  const entries: JournalEntry[] = [];
  const line = (account: string, credit: number, description: string): JournalLine =>
    credit >= 0 ? { account, debitMinor: 0, creditMinor: credit, description } : { account, debitMinor: -credit, creditMinor: 0, description };

  // The income and expense side, grouped back into the record each line came from.
  const groups = new Map<string, { date: string; source: JournalEntry["source"]; parts: PnlEntry[] }>();
  for (const e of loaded.entries) {
    // Posted entries are read whole from the journal below.
    if (e.source.type === "journal") continue;
    const key = `${e.source.type}:${e.source.id}:${e.date}`;
    const g = groups.get(key) ?? { date: e.date, source: e.source, parts: [] };
    g.parts.push(e);
    groups.set(key, g);
  }
  for (const [key, g] of groups) {
    const lines: JournalLine[] = [];
    const first = titleOf(g.source.type, g.parts);
    for (const e of g.parts) {
      // Income counts as a credit, an expense as a debit. What's held follows
      // its record: money in raises it, an expense pays it down.
      const credit = e.section === "income" ? e.amountMinor : e.section === "expenses" || e.source.type === "expense" ? -e.amountMinor : e.amountMinor;
      if (credit !== 0) lines.push(line(pnlSide(e), credit, e.description));
      // The part of an expense that isn't the business's is the owner's.
      const personal = e.section === "expenses" && e.fullAmountMinor !== undefined ? e.fullAmountMinor - e.amountMinor : 0;
      if (personal !== 0) lines.push(line(sys("owner"), -personal, `Personal share: ${e.description}`));
    }
    let owed = lines.reduce((t, l) => t + l.creditMinor - l.debitMinor, 0);
    const other = (account: string, credit: number) => {
      if (credit !== 0) lines.push(line(account, credit, first));
      owed += credit;
    };
    switch (g.source.type) {
      case "payment": {
        const t = tendered.get(g.source.id);
        const take = (kind: "gift_card" | "cash") => {
          const part = t && owed > 0 ? Math.min(t[kind], owed) : 0;
          if (t) t[kind] -= part;
          return part;
        };
        // On accrual a gift card that paid for something lowers what's owed on gift cards. (On cash the P&L already took it off.)
        const gift = accrual ? take("gift_card") : 0;
        if (gift !== 0) other(giftCards(), -gift);
        const to = paidToBank.get(g.source.id);
        const inCash = to ? 0 : take("cash");
        if (inCash !== 0) other(cash(), -inCash);
        if (owed !== 0) other(to ? moneyAccount(to) : sys("on_the_way"), -owed);
        break;
      }
      case "refund": {
        const tender = refundTender.get(g.source.id);
        other(tender === "cash" ? cash() : accrual && tender === "gift_card" ? giftCards() : sys("on_the_way"), -owed);
        break;
      }
      case "fee":
        other(sys("on_the_way"), -owed);
        break;
      case "expense":
        other(moneyAccount(paidFrom.get(g.source.id)), -owed);
        break;
      case "invoice":
        other(sys("receivable"), -owed);
        break;
      case "redemption":
        other(packages(), -owed);
        break;
      case "adjustment":
        other(adjustmentKind.get(g.source.id) === "package" ? packages() : giftCards(), -owed);
        break;
      case "item":
        other(sys("inventory"), -owed);
        break;
    }
    // Written the way a journal is: debits first, then credits.
    if (lines.length > 0) entries.push({ key, date: g.date, source: g.source, description: first, lines: debitsFirst(lines) });
  }

  for (const o of payouts.rows) {
    const net = Number(o.net);
    entries.push({
      key: `payout:${o.id}`, date: o.date as string, source: { type: "payout", id: o.id as string }, description: "Deposit",
      lines: [line(moneyAccount(o.account_id as string | null), -net, "Deposit"), line(sys("on_the_way"), net, "Deposit")],
    });
  }
  // A corrected gift card or package balance moves what's owed without any
  // money moving. Only where those balances are on the books at all.
  if (accrual) {
    for (const a of adjustments.rows) {
      if (a.reason !== "correction") continue;
      const amount = Number(a.amount);
      const what = [a.kind === "package" ? "Package balance corrected" : "Gift card balance corrected", a.note].filter(Boolean).join(", ");
      entries.push({
        key: `adjustment:${a.id}`, date: a.date as string, source: { type: "adjustment", id: a.id as string }, description: what,
        lines: [line(a.kind === "package" ? packages() : giftCards(), amount, what), line(sys("corrections"), -amount, what)],
      });
    }
  }
  const purchases = () => (held.has("purchases") ? categoryAccount(held.get("purchases")!, "held") : sys("owner"));
  for (const it of items.rows) {
    const cost = Number(it.cost);
    if (it.acquired >= range.from && it.acquired < range.to) {
      const what = `Came in: ${it.name}`;
      entries.push({
        key: `item:${it.id}:in`, date: it.acquired as string, source: { type: "item", id: it.id as string }, description: what,
        lines: [line(sys("inventory"), -cost, what), line(purchases(), cost, what)],
      });
    }
    if (it.status === "kept" && it.left && it.left >= range.from && it.left < range.to) {
      const what = `Kept for personal use: ${it.name}`;
      entries.push({
        key: `item:${it.id}:kept`, date: it.left as string, source: { type: "item", id: it.id as string }, description: what,
        lines: [line(sys("owner"), -cost, what), line(sys("inventory"), cost, what)],
      });
    }
  }

  const byId = new Map<string, JournalEntry>();
  for (const r of posted.rows) {
    let open = byId.get(r.id as string);
    if (!open) {
      open = { key: `journal:${r.id}`, date: r.date as string, source: { type: "journal", id: r.id as string }, description: r.memo as string, lines: [], manual: { opening: Boolean(r.opening) } };
      byId.set(r.id as string, open);
      entries.push(open);
    }
    const c = r.category_id ? loaded.cats.get(r.category_id as string) : undefined;
    // The same rule as the profit and loss: a line on an income or expense category counts there.
    const account = r.category_id
      ? c?.on_pnl && (c.type === "income" || c.type === "expense") ? categoryAccount(r.category_id as string, c.type) : categoryAccount(r.category_id as string, "held")
      : r.account_id ? moneyAccount(r.account_id as string) : sys(r.system_account as SystemAccount);
    open.lines.push({ account, debitMinor: Number(r.debit), creditMinor: Number(r.credit), description: (r.note as string | null) ?? (r.memo as string) });
  }

  entries.sort((a, b) => a.date.localeCompare(b.date));
  return {
    from: range.from, to: range.to, currency: loaded.s.currency, basis: loaded.s.accounting_basis,
    fiscalYearStartMonth: Number(biz.rows[0]?.fiscal_year_start_month ?? 1), accounts, entries,
  };
}

const debitsFirst = (lines: JournalLine[]) => [...lines.filter((l) => l.debitMinor > 0), ...lines.filter((l) => l.debitMinor === 0)];

/** What an entry is called: its one line's own words, or the record as a whole when it has several. */
function titleOf(type: JournalEntry["source"]["type"], parts: PnlEntry[]): string {
  const first = parts[0]!.description;
  if (parts.every((x) => x.description === first) || (type !== "payment" && type !== "refund")) return first;
  // Payment and refund lines end with who it was: "Tip, Pat Example".
  const who = first.slice(first.lastIndexOf(", ") + 2);
  return `${type === "payment" ? "Payment" : "Refund"}, ${who}`;
}

export interface AccountTotal {
  account: LedgerAccount;
  debitMinor: number;
  creditMinor: number;
}

const KIND_ORDER: AccountKind[] = ["asset", "liability", "equity", "income", "expense"];
/** What each part of the books is called on screen. */
export const KIND_LABELS: Record<AccountKind, string> = { asset: "Assets", liability: "Liabilities", equity: "Equity", income: "Income", expense: "Expenses" };
/** The same parts in plain words, for the line under each heading. */
export const KIND_HINTS: Record<AccountKind, string> = {
  asset: "What the business has.", liability: "What the business owes.", equity: "What's left for the owner: what was put in, taken out and earned.",
  income: "What came in.", expense: "What it cost.",
};
const byPlace = (a: LedgerAccount, b: LedgerAccount) =>
  KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) || a.sort - b.sort || a.name.localeCompare(b.name);

/** Debits and credits per account over the entries dated from `from` (inclusive) to `to` (exclusive); the whole journal when left out. */
export function accountTotals(j: Journal, from = j.from, to = j.to): AccountTotal[] {
  const totals = new Map<string, AccountTotal>();
  for (const e of j.entries) {
    if (e.date < from || e.date >= to) continue;
    for (const l of e.lines) {
      const t = totals.get(l.account) ?? { account: j.accounts.get(l.account)!, debitMinor: 0, creditMinor: 0 };
      t.debitMinor += l.debitMinor;
      t.creditMinor += l.creditMinor;
      totals.set(l.account, t);
    }
  }
  return [...totals.values()].sort((a, b) => byPlace(a.account, b.account));
}

export interface TrialBalanceRow {
  account: LedgerAccount;
  /** One of these is zero: an account's balance sits on one side. */
  debitMinor: number;
  creditMinor: number;
}

/** Each account's balance on its debit or credit side. The two columns add up to the same figure. */
export function trialBalance(j: Journal, from = j.from, to = j.to): { rows: TrialBalanceRow[]; debitMinor: number; creditMinor: number } {
  const rows = accountTotals(j, from, to)
    .map((t) => {
      const net = t.debitMinor - t.creditMinor;
      return { account: t.account, debitMinor: net > 0 ? net : 0, creditMinor: net < 0 ? -net : 0 };
    })
    .filter((r) => r.debitMinor !== 0 || r.creditMinor !== 0);
  return { rows, debitMinor: rows.reduce((t, r) => t + r.debitMinor, 0), creditMinor: rows.reduce((t, r) => t + r.creditMinor, 0) };
}

/**
 * The trial balance at the end of a day, as an accountant reads it: what each
 * balance sheet account holds, this fiscal year's income and expenses so
 * far, and one line for everything earned in the years before. The two
 * columns add up to the same figure. `j` must start at BOOKS_START.
 */
export function trialBalanceAt(j: Journal, asOf: string): { rows: TrialBalanceRow[]; debitMinor: number; creditMinor: number; yearStart: string } {
  const end = nextDay(asOf);
  const yearStart = fiscalYearStart(asOf, j.fiscalYearStartMonth);
  const net = new Map<string, number>();
  let earlier = 0;
  for (const e of j.entries) {
    if (e.date >= end) continue;
    for (const l of e.lines) {
      const kind = j.accounts.get(l.account)!.kind;
      const change = l.debitMinor - l.creditMinor;
      if ((kind === "income" || kind === "expense") && e.date < yearStart) earlier += change;
      else net.set(l.account, (net.get(l.account) ?? 0) + change);
    }
  }
  const rows: TrialBalanceRow[] = [...net.entries()]
    .filter(([, v]) => v !== 0)
    .map(([key, v]) => ({ account: j.accounts.get(key)!, debitMinor: v > 0 ? v : 0, creditMinor: v < 0 ? -v : 0 }));
  if (earlier !== 0)
    rows.push({ account: { key: "earned:earlier", name: "Earned in earlier years", kind: "equity", sort: 900 }, debitMinor: earlier > 0 ? earlier : 0, creditMinor: earlier < 0 ? -earlier : 0 });
  rows.sort((a, b) => byPlace(a.account, b.account));
  return { rows, debitMinor: rows.reduce((t, r) => t + r.debitMinor, 0), creditMinor: rows.reduce((t, r) => t + r.creditMinor, 0), yearStart };
}

export interface SheetRow {
  key: string;
  name: string;
  amountMinor: number;
  help?: string;
  /** What the bank's own page said the account held, when someone has entered that. */
  stated?: { amountMinor: number; on: string };
}

export interface BalanceSheet {
  /** The last day counted, YYYY-MM-DD. */
  asOf: string;
  currency: string;
  basis: "cash" | "accrual";
  assets: SheetRow[];
  liabilities: SheetRow[];
  equity: SheetRow[];
  totals: { assetsMinor: number; liabilitiesMinor: number; equityMinor: number };
  /** Assets less liabilities less equity: zero, always. Shown so a reader can see it. */
  differenceMinor: number;
  /** True once someone has posted what the accounts held when the books start. */
  hasOpening: boolean;
}

/** The first day of the fiscal year that holds `day`. */
export function fiscalYearStart(day: string, startMonth: number): string {
  const y = Number(day.slice(0, 4)), m = Number(day.slice(5, 7));
  const year = m >= startMonth ? y : y - 1;
  return `${year}-${String(startMonth).padStart(2, "0")}-01`;
}

/** The day after a YYYY-MM-DD day. */
export const nextDay = (day: string) => new Date(Date.parse(`${day}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

/** What the business has, owes and is worth at the end of `asOf` (YYYY-MM-DD). */
export async function balanceSheet(db: pg.ClientBase, businessId: string, asOf: string): Promise<BalanceSheet> {
  return sheetFrom(await journal(db, businessId, { from: BOOKS_START, to: nextDay(asOf) }), asOf);
}

/** The balance sheet at the end of `asOf`, from a journal that starts at BOOKS_START and reaches at least that day. */
export function sheetFrom(j: Journal, asOf: string): BalanceSheet {
  const end = nextDay(asOf);
  const yearStart = fiscalYearStart(asOf, j.fiscalYearStartMonth);
  const assets: SheetRow[] = [], liabilities: SheetRow[] = [], equity: SheetRow[] = [];
  let earlier = 0, thisYear = 0;
  for (const t of accountTotals(j, j.from, end)) {
    const net = t.debitMinor - t.creditMinor;
    if (net === 0) continue;
    const row = (amountMinor: number): SheetRow => ({
      key: t.account.key, name: t.account.name, amountMinor,
      ...(t.account.help ? { help: t.account.help } : {}), ...(t.account.stated ? { stated: t.account.stated } : {}),
    });
    if (t.account.kind === "asset") assets.push(row(net));
    else if (t.account.kind === "liability") liabilities.push(row(-net));
    else if (t.account.kind === "equity") equity.push(row(-net));
  }
  // Income less expenses is the owner's too: what was earned before this year, and this year so far.
  for (const e of j.entries) {
    if (e.date >= end) continue;
    for (const l of e.lines) {
      const kind = j.accounts.get(l.account)!.kind;
      if (kind !== "income" && kind !== "expense") continue;
      if (e.date < yearStart) earlier += l.creditMinor - l.debitMinor;
      else thisYear += l.creditMinor - l.debitMinor;
    }
  }
  if (earlier !== 0) equity.push({ key: "earned:earlier", name: "Earned in earlier years", amountMinor: earlier });
  equity.push({ key: "earned:this-year", name: "Earned this year so far", amountMinor: thisYear });
  const sum = (rows: SheetRow[]) => rows.reduce((t, r) => t + r.amountMinor, 0);
  const totals = { assetsMinor: sum(assets), liabilitiesMinor: sum(liabilities), equityMinor: sum(equity) };
  return {
    asOf, currency: j.currency, basis: j.basis, assets, liabilities, equity, totals,
    differenceMinor: totals.assetsMinor - totals.liabilitiesMinor - totals.equityMinor,
    hasOpening: j.entries.some((e) => e.manual?.opening),
  };
}

export interface AccountLine {
  entryKey: string;
  date: string;
  source: JournalEntry["source"];
  description: string;
  debitMinor: number;
  creditMinor: number;
  /** The account's balance after this line, on its own side (debit for what the business has or spent, credit for the rest). */
  balanceMinor: number;
}

/**
 * One account's lines in a period, with a running balance. An account on the
 * balance sheet starts from what it held before the period; income and
 * expense accounts start from zero.
 */
export function accountLedger(j: Journal, key: string, from: string, to: string): { account: LedgerAccount; openingMinor: number; lines: AccountLine[]; closingMinor: number } | null {
  const account = j.accounts.get(key);
  if (!account) return null;
  const debitSide = account.kind === "asset" || account.kind === "expense";
  const carries = account.kind === "asset" || account.kind === "liability" || account.kind === "equity";
  let balance = 0;
  const lines: AccountLine[] = [];
  for (const e of j.entries) {
    if (e.date >= to) continue;
    for (const l of e.lines) {
      if (l.account !== key) continue;
      const change = debitSide ? l.debitMinor - l.creditMinor : l.creditMinor - l.debitMinor;
      if (e.date < from) {
        if (carries) balance += change;
        continue;
      }
      lines.push({ entryKey: e.key, date: e.date, source: e.source, description: l.description, debitMinor: l.debitMinor, creditMinor: l.creditMinor, balanceMinor: 0, });
      lines[lines.length - 1]!.balanceMinor = change; // the change for now; made a running balance below
    }
  }
  const openingMinor = balance;
  for (const l of lines) {
    balance += l.balanceMinor;
    l.balanceMinor = balance;
  }
  return { account, openingMinor, lines, closingMinor: balance };
}

export interface AccountActivity {
  account: LedgerAccount;
  debitMinor: number;
  creditMinor: number;
  /** Where the account stood at the end of the period, on its own side. Income and expense accounts count the period only. */
  closingMinor: number;
}

/** Every account that moved in a period or still holds something at its end, in balance sheet order. `j` must start at BOOKS_START. */
export function accountActivity(j: Journal, from: string, to: string): AccountActivity[] {
  const rows = new Map<string, AccountActivity>();
  for (const e of j.entries) {
    if (e.date >= to) continue;
    for (const l of e.lines) {
      const account = j.accounts.get(l.account)!;
      const carries = account.kind === "asset" || account.kind === "liability" || account.kind === "equity";
      if (e.date < from && !carries) continue;
      const r = rows.get(l.account) ?? { account, debitMinor: 0, creditMinor: 0, closingMinor: 0 };
      if (e.date >= from) {
        r.debitMinor += l.debitMinor;
        r.creditMinor += l.creditMinor;
      }
      r.closingMinor += account.kind === "asset" || account.kind === "expense" ? l.debitMinor - l.creditMinor : l.creditMinor - l.debitMinor;
      rows.set(l.account, r);
    }
  }
  return [...rows.values()].filter((r) => r.debitMinor !== 0 || r.creditMinor !== 0 || r.closingMinor !== 0).sort((a, b) => byPlace(a.account, b.account));
}

// ---------------------------------------------------------------------------
// Posting by hand
// ---------------------------------------------------------------------------

export interface PostableAccount {
  /** c:<category id>, a:<account id> or s:<system account>. */
  key: string;
  name: string;
  kind: AccountKind;
}

/** Every account a person can post a journal line to, in balance sheet order. */
export async function postableAccounts(db: pg.ClientBase, businessId: string): Promise<PostableAccount[]> {
  const [cats, money] = await atOnce(db, [
    () => db.query("SELECT id, name, type::text AS type, on_pnl, sort_order FROM categories WHERE business_id = $1 AND archived_at IS NULL", [businessId]),
    () => db.query("SELECT id, type::text AS type, nickname, last_four FROM accounts WHERE business_id = $1 AND archived_at IS NULL", [businessId]),
  ]);
  const all: LedgerAccount[] = [
    ...money.rows.map((r) => ({ key: `a:${r.id}`, name: r.last_four ? `${r.nickname} (ends ${r.last_four})` : (r.nickname as string), ...(MONEY_KIND[r.type as string] ?? MONEY_KIND.other!) })),
    ...POSTABLE_SYSTEM.map((s) => ({ key: `s:${s}`, name: SYSTEM_ACCOUNTS[s].name, kind: SYSTEM_ACCOUNTS[s].kind as AccountKind, sort: SYSTEM_ACCOUNTS[s].sort })),
    // A category that is kept off the profit and loss posts as the owner's, whatever its type.
    ...cats.rows.map((c) => ({
      key: `c:${c.id}`, name: c.name as string, sort: Number(c.sort_order),
      kind: (c.on_pnl || BALANCE_KINDS.has(c.type as string) ? c.type : "equity") as AccountKind,
    })),
  ];
  return all.sort(byPlace).map(({ key, name, kind }) => ({ key, name, kind }));
}
const BALANCE_KINDS = new Set(["asset", "liability", "equity"]);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NewEntry = z.object({
  entryOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Enter a date."),
  memo: z.string().trim().min(1, "Say what the entry is for.").max(200),
  opening: z.boolean().default(false),
  lines: z.array(z.object({
    account: z.string().refine((k) => (k.startsWith("c:") || k.startsWith("a:") ? UUID.test(k.slice(2)) : k.startsWith("s:") && (POSTABLE_SYSTEM as readonly string[]).includes(k.slice(2))), "Choose an account."),
    debitMinor: z.number().int().min(0).max(99_999_999_999),
    creditMinor: z.number().int().min(0).max(99_999_999_999),
    note: z.string().trim().max(140).optional(),
  })).min(2, "An entry needs at least two lines.").max(100),
});
export type NewJournalEntry = z.input<typeof NewEntry>;

export class JournalError extends Error {}

/** Posts a balanced entry. Throws JournalError with words a person can act on. */
export async function postJournalEntry(db: pg.ClientBase, businessId: string, input: NewJournalEntry): Promise<string> {
  const parsed = NewEntry.safeParse(input);
  if (!parsed.success) throw new JournalError(parsed.error.issues[0]?.message ?? "That entry can't be posted.");
  const v = parsed.data;
  if (v.lines.some((l) => (l.debitMinor === 0) === (l.creditMinor === 0))) throw new JournalError("Each line needs an amount on one side: a debit or a credit.");
  const debits = v.lines.reduce((t, l) => t + l.debitMinor, 0), credits = v.lines.reduce((t, l) => t + l.creditMinor, 0);
  if (debits !== credits) throw new JournalError("The debits and credits don't add up to the same amount.");
  const { rows } = await db.query(
    "INSERT INTO journal_entries (business_id, entry_on, memo, opening) VALUES ($1, $2, $3, $4) RETURNING id",
    [businessId, v.entryOn, v.memo, v.opening],
  );
  const id = rows[0].id as string;
  const values: unknown[] = [businessId, id];
  const tuples = v.lines.map((l, i) => {
    const kind = l.account[0], ref = l.account.slice(2);
    values.push(i, kind === "c" ? ref : null, kind === "a" ? ref : null, kind === "s" ? ref : null, l.debitMinor, l.creditMinor, l.note || null);
    const n = values.length;
    return `($1, $2, $${n - 6}, $${n - 5}, $${n - 4}, $${n - 3}, $${n - 2}, $${n - 1}, $${n})`;
  });
  try {
    await db.query(
      `INSERT INTO journal_lines (business_id, entry_id, position, category_id, account_id, system_account, debit_minor, credit_minor, note) VALUES ${tuples.join(", ")}`,
      values,
    );
  } catch (e) {
    // A category or account from another business, or one that no longer exists.
    if ((e as { code?: string }).code === "23503") throw new JournalError("One of those accounts isn't in this business.");
    throw e;
  }
  return id;
}

export async function voidJournalEntry(db: pg.ClientBase, businessId: string, id: string, reason: string): Promise<void> {
  const res = await db.query(
    `UPDATE journal_entries SET voided_at = now(), voided_by = app.current_user_id(), void_reason = left($3, 140)
      WHERE business_id = $1 AND id = $2 AND voided_at IS NULL`,
    [businessId, id, reason.trim() || "Posted by mistake"],
  );
  if (res.rowCount !== 1) throw new JournalError("That entry is already voided or no longer exists.");
}

export interface PostedEntry {
  id: string;
  date: string;
  memo: string;
  opening: boolean;
  postedBy: string | null;
  /** YYYY-MM-DD in the business's time zone. */
  postedOn: string;
  voided: { on: string; by: string | null; reason: string | null } | null;
  lines: { account: string; name: string; kind: AccountKind; debitMinor: number; creditMinor: number; note: string | null }[];
}

/** Entries posted by hand, voided ones included, newest first: one by id, or those dated in a range (`to` exclusive). */
export async function postedEntries(db: pg.ClientBase, businessId: string, which: { id: string } | DateRange): Promise<PostedEntry[]> {
  const byId = "id" in which;
  const { rows } = await db.query(
    `SELECT e.id, to_char(e.entry_on, 'YYYY-MM-DD') AS date, e.memo, e.opening, coalesce(u.name, u.email::text) AS posted_by,
            to_char(e.created_at AT TIME ZONE b.time_zone, 'YYYY-MM-DD') AS posted_on,
            to_char(e.voided_at AT TIME ZONE b.time_zone, 'YYYY-MM-DD') AS voided_on, coalesce(v.name, v.email::text) AS voided_by, e.void_reason,
            l.category_id, l.account_id, l.system_account, l.debit_minor::bigint AS debit, l.credit_minor::bigint AS credit, l.note,
            c.name AS category, c.type::text AS category_type, c.on_pnl, a.nickname, a.last_four, a.type::text AS account_type
       FROM journal_entries e
       JOIN businesses b ON b.id = e.business_id
       JOIN journal_lines l ON l.entry_id = e.id
       LEFT JOIN categories c ON c.id = l.category_id
       LEFT JOIN accounts a ON a.id = l.account_id
       LEFT JOIN auth.users u ON u.id = e.created_by
       LEFT JOIN auth.users v ON v.id = e.voided_by
      WHERE e.business_id = $1 AND ${byId ? "e.id = $2" : "e.entry_on >= $2::date AND e.entry_on < $3::date"}
      ORDER BY e.entry_on DESC, e.created_at DESC, e.id, l.position`,
    byId ? [businessId, which.id] : [businessId, which.from, which.to],
  );
  const out = new Map<string, PostedEntry>();
  for (const r of rows) {
    let e = out.get(r.id as string);
    if (!e) {
      e = {
        id: r.id as string, date: r.date as string, memo: r.memo as string, opening: Boolean(r.opening), postedBy: r.posted_by as string | null, postedOn: r.posted_on as string,
        voided: r.voided_on ? { on: r.voided_on as string, by: r.voided_by as string | null, reason: r.void_reason as string | null } : null, lines: [],
      };
      out.set(e.id, e);
    }
    const system = r.system_account ? SYSTEM_ACCOUNTS[r.system_account as SystemAccount] : null;
    e.lines.push({
      account: r.category_id ? `c:${r.category_id}` : r.account_id ? `a:${r.account_id}` : `s:${r.system_account}`,
      name: r.category_id ? (r.category as string) : r.account_id ? (r.last_four ? `${r.nickname} (ends ${r.last_four})` : (r.nickname as string)) : system!.name,
      kind: r.category_id ? ((r.on_pnl || BALANCE_KINDS.has(r.category_type as string) ? r.category_type : "equity") as AccountKind)
        : r.account_id ? (MONEY_KIND[r.account_type as string] ?? MONEY_KIND.other!).kind : system!.kind,
      debitMinor: Number(r.debit), creditMinor: Number(r.credit), note: r.note as string | null,
    });
  }
  return [...out.values()];
}
