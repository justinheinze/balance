// Invoices and money owed. An invoice bills a client for work or products:
// numbered lines, an optional sales tax, a due date. It's a draft (not
// numbered, not counted, free to change) until it's issued. Money paid
// against it is an ordinary payment linked to it, so deposits, the bank and
// a cash-basis P&L see it like any other. On accrual the P&L counts the
// invoice itself on its issue date instead (see reports/pnl.ts).
//
// Every function that takes a db must run inside a transaction with the
// user's RLS context set.

import type pg from "pg";
import { randomBytes } from "node:crypto";
import { DateTime } from "luxon";
import { allocate } from "./money";
import type { Adapter } from "./adapter";
import { TENDERS } from "./canonical";
import { manualConnection, type Actor, type Ledger } from "./ledger";

export const INVOICE_LINE_KINDS = ["service", "product"] as const;
export type InvoiceLineKind = (typeof INVOICE_LINE_KINDS)[number];

/** A problem the person can fix, in words they can act on. */
export class InvoiceError extends Error {}

export interface InvoiceLineInput {
  kind: InvoiceLineKind;
  description: string;
  /** Thousandths: 1.5 hours is 1500. */
  quantityMilli: number;
  unitMinor: number;
  categoryId: string | null;
  taxable: boolean;
}

export interface InvoiceInput {
  partyId: string;
  issuedOn: string;
  dueOn: string;
  salesTaxRateId: string | null;
  note: string | null;
  lines: InvoiceLineInput[];
}

export type InvoiceStatus = "draft" | "open" | "partly_paid" | "late" | "paid" | "written_off" | "void";

export const STATUS_LABELS: Record<InvoiceStatus, string> = {
  draft: "Draft", open: "Open", partly_paid: "Partly paid", late: "Late", paid: "Paid", written_off: "Written off", void: "Void",
};

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Price times quantity, to the nearest cent (half up). Integer arithmetic only. */
export function lineAmount(quantityMilli: number, unitMinor: number): number {
  return Number((BigInt(quantityMilli) * BigInt(unitMinor) * 2n + 1000n) / 2000n);
}

/** Sales tax on the taxable part, at a rate in thousandths of a percent (8.25% = 8250), to the nearest cent. */
export function taxOn(taxableMinor: number, rateMilliPct: number): number {
  return Number((BigInt(taxableMinor) * BigInt(rateMilliPct) * 2n + 100000n) / 200000n);
}

export function totals(lines: Pick<InvoiceLineInput, "quantityMilli" | "unitMinor" | "taxable">[], rateMilliPct: number | null) {
  const amounts = lines.map((l) => lineAmount(l.quantityMilli, l.unitMinor));
  const subtotalMinor = amounts.reduce((s, a) => s + a, 0);
  const taxable = lines.reduce((s, l, i) => s + (l.taxable ? amounts[i]! : 0), 0);
  const taxMinor = rateMilliPct === null ? 0 : taxOn(taxable, rateMilliPct);
  return { amounts, subtotalMinor, taxMinor, totalMinor: subtotalMinor + taxMinor };
}

/** "1.5" or "2" as thousandths. Null when it isn't a quantity. */
export function parseQuantity(s: string): number | null {
  const m = /^\s*(\d{1,6})(?:\.(\d{1,3}))?\s*$/.exec(s);
  if (!m) return null;
  const v = Number(m[1]) * 1000 + Number((m[2] ?? "").padEnd(3, "0"));
  return v > 0 ? v : null;
}

export function formatQuantity(milli: number): string {
  return String(Number((milli / 1000).toFixed(3)));
}

/** An unguessable key for the client's link. */
export function newLinkKey(): string {
  const alphabet = "abcdefghijkmnpqrstuvwxyz23456789";
  return Array.from(randomBytes(32), (b) => alphabet[b % alphabet.length]).join("");
}

export function invoiceStatus(i: { issued: boolean; voided: boolean; writtenOff: boolean; totalMinor: number; paidMinor: number; dueOn: string }, today: string): InvoiceStatus {
  if (i.voided) return "void";
  if (!i.issued) return "draft";
  if (i.paidMinor >= i.totalMinor) return "paid";
  if (i.writtenOff) return "written_off";
  if (i.dueOn < today) return "late";
  return i.paidMinor > 0 ? "partly_paid" : "open";
}

/** Days past due on `today`; 0 when not late yet. */
export function daysLate(dueOn: string, today: string): number {
  return Math.max(0, Math.round(DateTime.fromISO(today).diff(DateTime.fromISO(dueOn), "days").days));
}

export const AGE_BUCKETS = [
  { key: "current", label: "Not due yet", min: 0, max: 0 },
  { key: "1_30", label: "1 to 30 days late", min: 1, max: 30 },
  { key: "31_60", label: "31 to 60 days late", min: 31, max: 60 },
  { key: "61_90", label: "61 to 90 days late", min: 61, max: 90 },
  { key: "over_90", label: "Over 90 days late", min: 91, max: Infinity },
] as const;
export type AgeBucket = (typeof AGE_BUCKETS)[number]["key"];

export function ageBucket(late: number): AgeBucket {
  return AGE_BUCKETS.find((b) => late >= b.min && late <= b.max)!.key;
}

function validate(input: InvoiceInput) {
  if (!ISO_DATE.test(input.issuedOn) || !DateTime.fromISO(input.issuedOn).isValid) throw new InvoiceError("Pick the invoice date.");
  if (!ISO_DATE.test(input.dueOn) || !DateTime.fromISO(input.dueOn).isValid) throw new InvoiceError("Pick the due date.");
  if (input.dueOn < input.issuedOn) throw new InvoiceError("The due date can't be before the invoice date.");
  if (input.lines.length === 0) throw new InvoiceError("Add at least one line.");
  if (input.lines.length > 200) throw new InvoiceError("An invoice can have at most 200 lines.");
  for (const l of input.lines) {
    if (!INVOICE_LINE_KINDS.includes(l.kind)) throw new InvoiceError("Each line is a service or a product.");
    if (!l.description.trim()) throw new InvoiceError("Every line needs a description.");
    if (l.description.trim().length > 300) throw new InvoiceError("Keep each description under 300 characters.");
    if (!Number.isSafeInteger(l.quantityMilli) || l.quantityMilli <= 0 || l.quantityMilli > 1_000_000_000) throw new InvoiceError("Every line needs a quantity, like 1 or 2.5.");
    if (!Number.isSafeInteger(l.unitMinor) || l.unitMinor < 0) throw new InvoiceError("Prices can't be negative. Lower the price of a line for a discount.");
  }
  if (input.note && input.note.length > 1000) throw new InvoiceError("Keep the note under 1,000 characters.");
}

/**
 * Saves a draft: a new one, or changes to one that isn't issued yet. Returns its id.
 * The lines are replaced as a whole.
 */
export async function saveDraft(db: pg.ClientBase, businessId: string, input: InvoiceInput, invoiceId?: string): Promise<string> {
  validate(input);
  const rate = input.salesTaxRateId
    ? (await db.query("SELECT rate_milli_pct FROM sales_tax_rates WHERE business_id = $1 AND id = $2 AND archived_at IS NULL", [businessId, input.salesTaxRateId])).rows[0]
    : null;
  if (input.salesTaxRateId && !rate) throw new InvoiceError("That sales tax rate was removed. Pick another.");
  const t = totals(input.lines, rate ? Number(rate.rate_milli_pct) : null);
  const client = (await db.query("SELECT 1 FROM parties WHERE business_id = $1 AND id = $2 AND type = 'client' AND voided_at IS NULL", [businessId, input.partyId])).rows[0];
  if (!client) throw new InvoiceError("Pick who the invoice is for.");
  const note = input.note?.trim() || null;
  let id = invoiceId;
  if (id) {
    const cur = (await db.query("SELECT issued_at, voided_at FROM invoices WHERE business_id = $1 AND id = $2 FOR UPDATE", [businessId, id])).rows[0];
    if (!cur) throw new InvoiceError("That invoice isn't here any more.");
    if (cur.voided_at) throw new InvoiceError("That draft was discarded.");
    if (cur.issued_at) throw new InvoiceError("This invoice is already issued. Void it and make a new one to change it.");
    await db.query("DELETE FROM invoice_lines WHERE invoice_id = $1", [id]);
    await db.query(
      `UPDATE invoices SET party_id = $3, issued_on = $4, due_on = $5, sales_tax_rate_id = $6, note = $7,
              subtotal_minor = $8, tax_minor = $9, total_minor = $10
        WHERE business_id = $1 AND id = $2`,
      [businessId, id, input.partyId, input.issuedOn, input.dueOn, input.salesTaxRateId, note, t.subtotalMinor, t.taxMinor, t.totalMinor],
    );
  } else {
    id = (await db.query(
      `INSERT INTO invoices (business_id, party_id, issued_on, due_on, currency, sales_tax_rate_id, note, subtotal_minor, tax_minor, total_minor, link_key)
       SELECT $1, $2, $3, $4, currency, $5, $6, $7, $8, $9, $10 FROM businesses WHERE id = $1 RETURNING id`,
      [businessId, input.partyId, input.issuedOn, input.dueOn, input.salesTaxRateId, note, t.subtotalMinor, t.taxMinor, t.totalMinor, newLinkKey()],
    )).rows[0].id as string;
  }
  for (const [i, l] of input.lines.entries()) {
    await db.query(
      `INSERT INTO invoice_lines (business_id, invoice_id, position, kind, description, quantity_milli, unit_minor, amount_minor, category_id, taxable)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [businessId, id, i + 1, l.kind, l.description.trim(), l.quantityMilli, l.unitMinor, t.amounts[i], l.categoryId, l.taxable && Boolean(rate)],
    );
  }
  return id!;
}

export interface InvoiceSettings {
  fromDetails: string | null;
  paymentInstructions: string | null;
  replyTo: string | null;
  dueDays: number;
  numberPrefix: string;
  nextNumber: number;
}

export async function loadInvoiceSettings(db: pg.ClientBase, businessId: string): Promise<InvoiceSettings> {
  const r = (await db.query("SELECT * FROM invoice_settings WHERE business_id = $1", [businessId])).rows[0];
  return {
    fromDetails: r?.from_details ?? null, paymentInstructions: r?.payment_instructions ?? null, replyTo: r?.reply_to ?? null,
    dueDays: r ? Number(r.due_days) : 14, numberPrefix: r?.number_prefix ?? "INV-", nextNumber: r ? Number(r.next_number) : 1,
  };
}

export async function saveInvoiceSettings(db: pg.ClientBase, businessId: string, s: InvoiceSettings): Promise<void> {
  if (!/^[A-Za-z0-9-]{0,10}$/.test(s.numberPrefix)) throw new InvoiceError("Use up to 10 letters, numbers or dashes before the number, like INV-.");
  if (!Number.isInteger(s.nextNumber) || s.nextNumber < 1 || s.nextNumber > 99999999) throw new InvoiceError("The next number is a whole number, 1 or more.");
  if (!Number.isInteger(s.dueDays) || s.dueDays < 0 || s.dueDays > 365) throw new InvoiceError("Days to pay is between 0 and 365.");
  if (s.replyTo && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(s.replyTo)) throw new InvoiceError("Give the reply address as an email, like you@example.com.");
  if ((s.fromDetails?.length ?? 0) > 500) throw new InvoiceError("Keep your details under 500 characters.");
  if ((s.paymentInstructions?.length ?? 0) > 1000) throw new InvoiceError("Keep the payment instructions under 1,000 characters.");
  // A number already used can't be used again.
  const taken = (await db.query("SELECT 1 FROM invoices WHERE business_id = $1 AND number = $2", [businessId, formatNumber(s.numberPrefix, s.nextNumber)])).rows[0];
  if (taken) throw new InvoiceError(`${formatNumber(s.numberPrefix, s.nextNumber)} is already used. Pick a higher next number.`);
  await db.query(
    `INSERT INTO invoice_settings (business_id, from_details, payment_instructions, reply_to, due_days, number_prefix, next_number)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (business_id) DO UPDATE SET from_details = $2, payment_instructions = $3, reply_to = $4, due_days = $5, number_prefix = $6, next_number = $7`,
    [businessId, s.fromDetails?.trim() || null, s.paymentInstructions?.trim() || null, s.replyTo?.trim() || null, s.dueDays, s.numberPrefix, s.nextNumber],
  );
}

export const formatNumber = (prefix: string, n: number) => `${prefix}${String(n).padStart(4, "0")}`;

/** Issues a draft: gives it the next number and fixes its lines. Returns the number. */
export async function issueInvoice(db: pg.ClientBase, businessId: string, invoiceId: string): Promise<string> {
  const inv = (await db.query("SELECT issued_at, voided_at, total_minor FROM invoices WHERE business_id = $1 AND id = $2 FOR UPDATE", [businessId, invoiceId])).rows[0];
  if (!inv || inv.voided_at) throw new InvoiceError("That invoice isn't here any more.");
  if (inv.issued_at) throw new InvoiceError("This invoice is already issued.");
  if (Number(inv.total_minor) <= 0) throw new InvoiceError("An invoice for nothing can't be issued. Add a price to a line.");
  await db.query("INSERT INTO invoice_settings (business_id) VALUES ($1) ON CONFLICT (business_id) DO NOTHING", [businessId]);
  const s = (await db.query("SELECT number_prefix, next_number FROM invoice_settings WHERE business_id = $1 FOR UPDATE", [businessId])).rows[0];
  let n = Number(s.next_number);
  // Skip past any number already used (say the prefix was changed back).
  while ((await db.query("SELECT 1 FROM invoices WHERE business_id = $1 AND number = $2", [businessId, formatNumber(s.number_prefix, n)])).rows[0]) n++;
  const number = formatNumber(s.number_prefix, n);
  await db.query("UPDATE invoice_settings SET next_number = $2 WHERE business_id = $1", [businessId, n + 1]);
  await db.query("UPDATE invoices SET number = $3, issued_at = now() WHERE business_id = $1 AND id = $2", [businessId, invoiceId, number]);
  return number;
}

/** Discards a draft, or voids an issued invoice that has no payments. */
export async function voidInvoice(db: pg.ClientBase, businessId: string, invoiceId: string, reason: string | null): Promise<void> {
  const inv = (await db.query("SELECT voided_at FROM invoices WHERE business_id = $1 AND id = $2 FOR UPDATE", [businessId, invoiceId])).rows[0];
  if (!inv) throw new InvoiceError("That invoice isn't here any more.");
  if (inv.voided_at) return;
  const paid = (await db.query("SELECT 1 FROM invoice_payments WHERE invoice_id = $1 AND voided_at IS NULL", [invoiceId])).rows[0];
  if (paid) throw new InvoiceError("This invoice has payments. Unlink them first, or write off what's left instead.");
  await db.query("UPDATE invoices SET voided_at = now(), voided_by = app.current_user_id(), void_reason = $3 WHERE business_id = $1 AND id = $2",
    [businessId, invoiceId, reason?.trim().slice(0, 200) || null]);
}

export async function markSent(db: pg.ClientBase, businessId: string, invoiceId: string, to: string, reminder: boolean): Promise<void> {
  await db.query(
    reminder
      ? "UPDATE invoices SET reminded_at = now(), sent_to = $3 WHERE business_id = $1 AND id = $2"
      : "UPDATE invoices SET sent_at = now(), sent_to = $3 WHERE business_id = $1 AND id = $2",
    [businessId, invoiceId, to],
  );
  // Remember the address for next time, when the client had none.
  await db.query(
    "UPDATE parties SET email = $3 WHERE business_id = $1 AND id = (SELECT party_id FROM invoices WHERE id = $2) AND email IS NULL",
    [businessId, invoiceId, to],
  );
}

/** Records what's still owed as not coming, on a day. Undone by passing null. */
export async function writeOff(db: pg.ClientBase, businessId: string, invoiceId: string, on: string | null, note: string | null, today: string): Promise<void> {
  const d = await invoiceDetail(db, businessId, invoiceId, today);
  if (!d || !d.issued || d.voided) throw new InvoiceError("Only an issued invoice can be written off.");
  if (on === null) {
    await db.query("UPDATE invoices SET written_off_on = NULL, written_off_minor = NULL, write_off_note = NULL WHERE business_id = $1 AND id = $2", [businessId, invoiceId]);
    return;
  }
  if (!ISO_DATE.test(on)) throw new InvoiceError("Pick the day you decided it won't be paid.");
  if (on < d.issuedOn) throw new InvoiceError("That's before the invoice date.");
  if (d.writtenOff) throw new InvoiceError("This invoice is already written off.");
  if (d.owedMinor <= 0) throw new InvoiceError("Nothing is owed on this invoice.");
  await db.query("UPDATE invoices SET written_off_on = $3, written_off_minor = $4, write_off_note = $5 WHERE business_id = $1 AND id = $2",
    [businessId, invoiceId, on, d.owedMinor, note?.trim().slice(0, 300) || null]);
}

export interface InvoiceSummary {
  id: string;
  number: string | null;
  partyId: string;
  client: string;
  issuedOn: string;
  dueOn: string;
  currency: string;
  totalMinor: number;
  paidMinor: number;
  /** What's still to come: total less paid less any write-off. */
  owedMinor: number;
  status: InvoiceStatus;
  daysLate: number;
  sentAt: string | null;
  viewedAt: string | null;
}

export interface InvoiceDetail extends InvoiceSummary {
  issued: boolean;
  voided: boolean;
  voidReason: string | null;
  writtenOff: { on: string; minor: number; note: string | null } | null;
  linkKey: string;
  note: string | null;
  subtotalMinor: number;
  taxMinor: number;
  salesTax: { id: string; name: string; milliPct: number } | null;
  sentTo: string | null;
  remindedAt: string | null;
  clientEmail: string | null;
  lines: { id: string; position: number; kind: InvoiceLineKind; description: string; quantityMilli: number; unitMinor: number; amountMinor: number; categoryId: string | null; category: string | null; taxable: boolean }[];
  payments: { linkId: string; paymentId: string; date: string; amountMinor: number; tender: string | null; recordedHere: boolean }[];
}

const PAID = `coalesce((
  SELECT sum(x.gross_minor - coalesce((SELECT sum(r.amount_minor) FROM refunds r WHERE r.payment_id = x.id AND r.voided_at IS NULL), 0))
    FROM invoice_payments ip JOIN payments x ON x.id = ip.payment_id
   WHERE ip.invoice_id = i.id AND ip.voided_at IS NULL AND x.voided_at IS NULL), 0)::bigint`;

const SUMMARY_COLS = `
  i.id, i.number, i.party_id, pa.display_name AS client, to_char(i.issued_on, 'YYYY-MM-DD') AS issued_on, to_char(i.due_on, 'YYYY-MM-DD') AS due_on,
  i.currency, i.total_minor::bigint AS total, ${PAID} AS paid, i.issued_at IS NOT NULL AS issued, i.voided_at IS NOT NULL AS voided,
  i.written_off_minor::bigint AS written_off_minor, i.sent_at, i.viewed_at`;

function summary(r: Record<string, unknown>, today: string): InvoiceSummary {
  const totalMinor = Number(r.total);
  const paidMinor = Number(r.paid);
  const status = invoiceStatus({ issued: Boolean(r.issued), voided: Boolean(r.voided), writtenOff: r.written_off_minor !== null, totalMinor, paidMinor, dueOn: r.due_on as string }, today);
  const owed = status === "draft" || status === "void" ? 0 : Math.max(0, totalMinor - paidMinor - Number(r.written_off_minor ?? 0));
  return {
    id: r.id as string, number: r.number as string | null, partyId: r.party_id as string, client: r.client as string,
    issuedOn: r.issued_on as string, dueOn: r.due_on as string, currency: r.currency as string,
    totalMinor, paidMinor, owedMinor: owed, status, daysLate: owed > 0 ? daysLate(r.due_on as string, today) : 0,
    sentAt: r.sent_at ? new Date(r.sent_at as string).toISOString() : null, viewedAt: r.viewed_at ? new Date(r.viewed_at as string).toISOString() : null,
  };
}

export type InvoiceFilter = "owed" | "draft" | "paid" | "all";

/** Invoices, newest first. "owed" is every issued invoice with something still to come. */
export async function listInvoices(db: pg.ClientBase, businessId: string, filter: InvoiceFilter, today: string, partyId?: string): Promise<InvoiceSummary[]> {
  const { rows } = await db.query(
    `SELECT ${SUMMARY_COLS}
       FROM invoices i JOIN parties pa ON pa.id = i.party_id
      WHERE i.business_id = $1 AND ($2::uuid IS NULL OR i.party_id = $2)
      ORDER BY i.issued_at IS NULL DESC, i.issued_on DESC, i.number DESC NULLS FIRST, i.created_at DESC`,
    [businessId, partyId ?? null],
  );
  const all = rows.map((r) => summary(r, today));
  switch (filter) {
    case "owed": return all.filter((i) => i.owedMinor > 0).sort((a, b) => a.dueOn.localeCompare(b.dueOn));
    case "draft": return all.filter((i) => i.status === "draft");
    case "paid": return all.filter((i) => i.status === "paid" || i.status === "written_off");
    case "all": return [...all.filter((i) => i.status !== "void"), ...all.filter((i) => i.status === "void")];
  }
}

export async function invoiceDetail(db: pg.ClientBase, businessId: string, invoiceId: string, today: string): Promise<InvoiceDetail | null> {
  const r = (await db.query(
    `SELECT ${SUMMARY_COLS}, i.void_reason, to_char(i.written_off_on, 'YYYY-MM-DD') AS written_off_on, i.write_off_note, i.link_key, i.note,
            i.subtotal_minor::bigint AS subtotal, i.tax_minor::bigint AS tax, i.sales_tax_rate_id, str.name AS rate_name, str.rate_milli_pct,
            i.sent_to, i.reminded_at, pa.email AS client_email
       FROM invoices i JOIN parties pa ON pa.id = i.party_id LEFT JOIN sales_tax_rates str ON str.id = i.sales_tax_rate_id
      WHERE i.business_id = $1 AND i.id = $2`,
    [businessId, invoiceId],
  )).rows[0];
  if (!r) return null;
  const lines = (await db.query(
    `SELECT l.id, l.position, l.kind, l.description, l.quantity_milli, l.unit_minor::bigint AS unit, l.amount_minor::bigint AS amount, l.category_id, c.name AS category, l.taxable
       FROM invoice_lines l LEFT JOIN categories c ON c.id = l.category_id WHERE l.invoice_id = $1 ORDER BY l.position`,
    [invoiceId],
  )).rows;
  const payments = (await db.query(
    `SELECT ip.id AS link_id, p.id, to_char(app.local_date($1, p.occurred_at), 'YYYY-MM-DD') AS date,
            (p.gross_minor - coalesce((SELECT sum(rf.amount_minor) FROM refunds rf WHERE rf.payment_id = p.id AND rf.voided_at IS NULL), 0))::bigint AS amount,
            (SELECT t.tender::text FROM payment_tenders t WHERE t.payment_id = p.id AND t.voided_at IS NULL ORDER BY t.tender_key LIMIT 1) AS tender,
            ip.line_amounts IS NOT NULL AS here
       FROM invoice_payments ip JOIN payments p ON p.id = ip.payment_id
      WHERE ip.invoice_id = $2 AND ip.voided_at IS NULL AND p.voided_at IS NULL
      ORDER BY p.occurred_at`,
    [businessId, invoiceId],
  )).rows;
  return {
    ...summary(r, today),
    issued: r.issued, voided: r.voided, voidReason: r.void_reason,
    writtenOff: r.written_off_on ? { on: r.written_off_on, minor: Number(r.written_off_minor), note: r.write_off_note } : null,
    linkKey: r.link_key, note: r.note, subtotalMinor: Number(r.subtotal), taxMinor: Number(r.tax),
    salesTax: r.sales_tax_rate_id ? { id: r.sales_tax_rate_id, name: r.rate_name, milliPct: Number(r.rate_milli_pct) } : null,
    sentTo: r.sent_to, remindedAt: r.reminded_at ? new Date(r.reminded_at).toISOString() : null, clientEmail: r.client_email,
    lines: lines.map((l) => ({
      id: l.id, position: Number(l.position), kind: l.kind, description: l.description, quantityMilli: Number(l.quantity_milli),
      unitMinor: Number(l.unit), amountMinor: Number(l.amount), categoryId: l.category_id, category: l.category, taxable: l.taxable,
    })),
    payments: payments.map((p) => ({ linkId: p.link_id, paymentId: p.id, date: p.date, amountMinor: Number(p.amount), tender: p.tender, recordedHere: p.here })),
  };
}

/**
 * How a payment of `payMinor` splits across the invoice's lines and its tax,
 * given what earlier payments recorded here already covered: in proportion
 * to what each still needs, in whole cents, never more than a line still
 * needs. Paying the rest covers every line exactly.
 */
export function splitPayment(parts: { key: string; amountMinor: number }[], done: Record<string, number>, payMinor: number): Record<string, number> {
  const left = parts.map((p) => Math.max(0, p.amountMinor - (done[p.key] ?? 0)));
  const room = left.reduce((s, v) => s + v, 0);
  if (payMinor <= 0) throw new InvoiceError("The amount has to be more than zero.");
  if (payMinor > room) throw new InvoiceError("That's more than the invoice still needs.");
  const shares = allocate(left, payMinor);
  const out: Record<string, number> = {};
  parts.forEach((p, i) => { if (shares[i]! > 0) out[p.key] = shares[i]!; });
  return out;
}

/** What earlier payments recorded here covered of each line (and "tax"). */
export async function coveredSoFar(db: pg.ClientBase, invoiceId: string): Promise<Record<string, number>> {
  const { rows } = await db.query(
    `SELECT ip.line_amounts FROM invoice_payments ip JOIN payments p ON p.id = ip.payment_id
      WHERE ip.invoice_id = $1 AND ip.voided_at IS NULL AND p.voided_at IS NULL AND ip.line_amounts IS NOT NULL`,
    [invoiceId],
  );
  const done: Record<string, number> = {};
  for (const r of rows) for (const [k, v] of Object.entries(r.line_amounts as Record<string, number>)) done[k] = (done[k] ?? 0) + Number(v);
  return done;
}

/** The parts a payment splits across: each line, then the tax. */
export function paymentParts(d: Pick<InvoiceDetail, "lines" | "taxMinor">) {
  return [...d.lines.map((l) => ({ key: l.id, amountMinor: l.amountMinor })), ...(d.taxMinor > 0 ? [{ key: "tax", amountMinor: d.taxMinor }] : [])];
}

/** The payment lines for one share of an invoice, in the shape the payment form posts. */
export function paymentLinesFor(d: Pick<InvoiceDetail, "lines" | "salesTax">, shares: Record<string, number>) {
  const out: { kind: string; amountMinor: number; categoryId?: string; taxable?: boolean; salesTaxRateId?: string }[] = [];
  for (const l of d.lines) {
    const amt = shares[l.id];
    if (!amt) continue;
    out.push({
      kind: l.kind, amountMinor: amt, ...(l.categoryId ? { categoryId: l.categoryId } : {}),
      ...(d.salesTax ? { taxable: l.taxable, ...(l.taxable ? { salesTaxRateId: d.salesTax.id } : {}) } : {}),
    });
  }
  if (shares.tax && d.salesTax) out.push({ kind: "sales_tax", amountMinor: shares.tax, salesTaxRateId: d.salesTax.id });
  return out;
}

/**
 * Records money received against an invoice: a payment split across the
 * invoice's lines (and its sales tax) in proportion to what each still
 * needs, then linked to the invoice. `entryId` makes a double-tapped Save one payment.
 */
export async function recordInvoicePaymentWith(ledger: Ledger, adapter: Adapter, actor: Actor, invoiceId: string, p: { entryId: string; on: string; amountMinor: number; tender: string }, today: string): Promise<void> {
  if (!(TENDERS as readonly string[]).includes(p.tender) || p.tender === "gift_card") throw new InvoiceError("Pick how they paid.");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(p.on)) throw new InvoiceError("Pick the day the money came in.");
  if (p.on > today) throw new InvoiceError("That day hasn't happened yet.");
  await ledger.tx(actor, async (db) => {
    // Saved already (a double-tapped Save): one payment, not two.
    if ((await db.query("SELECT 1 FROM payments WHERE business_id = $1 AND source = 'manual' AND external_id = $2", [actor.businessId, p.entryId])).rows[0]) return;
    const d = await invoiceDetail(db, actor.businessId, invoiceId, today);
    if (!d || !d.issued || d.voided) throw new InvoiceError("Only an issued invoice can be paid.");
    if (p.amountMinor > d.owedMinor) throw new InvoiceError(`That's more than the ${d.owedMinor > 0 ? "amount still owed" : "invoice needs"}.`);
    const shares = splitPayment(paymentParts(d), await coveredSoFar(db, invoiceId), p.amountMinor);
    const tz = (await db.query("SELECT time_zone FROM businesses WHERE id = $1", [actor.businessId])).rows[0].time_zone as string;
    // Noon on the day, so the day stays the day whatever the clock says.
    const at = DateTime.fromISO(`${p.on}T12:00`, { zone: tz }).toISO()!;
    const conn = manualConnection(actor.businessId);
    const inputs = await adapter.handleWebhook!({
      headers: {}, authenticatedUserId: actor.userId,
      body: {
        entryType: "payment", entryId: p.entryId, occurredAt: at, clientRef: `db:${d.partyId}`,
        lines: paymentLinesFor(d, shares),
        tenders: [{ tender: p.tender, amountMinor: p.amountMinor }],
      },
    }, conn);
    const res = await ledger.ingestIn(db, actor, adapter, conn, inputs);
    if (res.failed.length) throw new InvoiceError(res.failed[0]!.error);
    const rec = res.records.find((r) => r.type === "payment");
    if (!rec) return; // already recorded: a double-tapped Save
    await linkPayment(db, actor.businessId, invoiceId, rec.id, shares);
  });
}

/** Links a payment to an invoice. `lineAmounts` only for a payment made from the invoice here. */
export async function linkPayment(db: pg.ClientBase, businessId: string, invoiceId: string, paymentId: string, lineAmounts: Record<string, number> | null): Promise<void> {
  try {
    await db.query("SAVEPOINT link_payment");
    await db.query("INSERT INTO invoice_payments (business_id, invoice_id, payment_id, line_amounts) VALUES ($1, $2, $3, $4)",
      [businessId, invoiceId, paymentId, lineAmounts ? JSON.stringify(lineAmounts) : null]);
    await db.query("RELEASE SAVEPOINT link_payment");
  } catch (e) {
    await db.query("ROLLBACK TO SAVEPOINT link_payment");
    const code = (e as { code?: string }).code;
    if (code === "IV001") throw new InvoiceError("That payment is more than the invoice still needs.");
    if (code === "23505") throw new InvoiceError("That payment already pays another invoice.");
    throw e;
  }
}

export async function unlinkPayment(db: pg.ClientBase, businessId: string, linkId: string): Promise<void> {
  await db.query("UPDATE invoice_payments SET voided_at = now(), voided_by = app.current_user_id() WHERE business_id = $1 AND id = $2 AND voided_at IS NULL", [businessId, linkId]);
}

export interface PaymentCandidate {
  id: string;
  date: string;
  client: string | null;
  amountMinor: number;
  sameClient: boolean;
}

/**
 * Payments already in the books that could be this invoice's: not linked to
 * any invoice, no more than what's owed, from a month before the invoice on.
 * The client's own come first.
 */
export async function paymentCandidates(db: pg.ClientBase, businessId: string, invoiceId: string, today: string): Promise<PaymentCandidate[]> {
  const d = await invoiceDetail(db, businessId, invoiceId, today);
  if (!d || d.owedMinor <= 0) return [];
  const { rows } = await db.query(
    `SELECT p.id, to_char(app.local_date($1, p.occurred_at), 'YYYY-MM-DD') AS date, pa.display_name AS client, p.party_id = $2 AS same,
            (p.gross_minor - coalesce((SELECT sum(r.amount_minor) FROM refunds r WHERE r.payment_id = p.id AND r.voided_at IS NULL), 0))::bigint AS amount
       FROM payments p LEFT JOIN parties pa ON pa.id = p.party_id
      WHERE p.business_id = $1 AND p.voided_at IS NULL AND p.status = 'completed'
        AND app.local_date($1, p.occurred_at) >= ($3::date - 31)
        AND NOT EXISTS (SELECT 1 FROM invoice_payments ip WHERE ip.payment_id = p.id AND ip.voided_at IS NULL)
      ORDER BY (p.party_id = $2) DESC NULLS LAST, p.occurred_at DESC
      LIMIT 200`,
    [businessId, d.partyId, d.issuedOn],
  );
  return rows
    .map((r) => ({ id: r.id, date: r.date, client: r.client, amountMinor: Number(r.amount), sameClient: Boolean(r.same) }))
    .filter((c) => c.amountMinor > 0 && c.amountMinor <= d.owedMinor && (c.sameClient || c.amountMinor === d.owedMinor))
    .slice(0, 20);
}

export interface MoneyOwed {
  currency: string;
  totalMinor: number;
  lateMinor: number;
  count: number;
  lateCount: number;
  buckets: { key: AgeBucket; label: string; minor: number; count: number }[];
  byClient: { partyId: string; client: string; owedMinor: number; lateMinor: number; count: number; oldestDaysLate: number }[];
}

/** Everything clients owe on issued invoices on `today`, by age and by client. */
export async function moneyOwed(db: pg.ClientBase, businessId: string, today: string): Promise<MoneyOwed> {
  const currency = (await db.query("SELECT currency FROM businesses WHERE id = $1", [businessId])).rows[0]?.currency ?? "USD";
  const open = await listInvoices(db, businessId, "owed", today);
  const buckets = AGE_BUCKETS.map((b) => ({ key: b.key, label: b.label, minor: 0, count: 0 }));
  const clients = new Map<string, MoneyOwed["byClient"][number]>();
  for (const i of open) {
    const b = buckets.find((x) => x.key === ageBucket(i.daysLate))!;
    b.minor += i.owedMinor;
    b.count++;
    const c = clients.get(i.partyId) ?? { partyId: i.partyId, client: i.client, owedMinor: 0, lateMinor: 0, count: 0, oldestDaysLate: 0 };
    c.owedMinor += i.owedMinor;
    c.count++;
    if (i.daysLate > 0) c.lateMinor += i.owedMinor;
    c.oldestDaysLate = Math.max(c.oldestDaysLate, i.daysLate);
    clients.set(i.partyId, c);
  }
  const late = open.filter((i) => i.daysLate > 0);
  return {
    currency,
    totalMinor: open.reduce((s, i) => s + i.owedMinor, 0),
    lateMinor: late.reduce((s, i) => s + i.owedMinor, 0),
    count: open.length,
    lateCount: late.length,
    buckets,
    byClient: [...clients.values()].sort((a, b) => b.owedMinor - a.owedMinor || a.client.localeCompare(b.client)),
  };
}

/**
 * What clients owed on issued invoices at the start of a day, for the
 * balances report: invoiced before it, less what was paid and written off
 * before it.
 */
export async function owedAt(db: pg.ClientBase, businessId: string, asOf: string): Promise<number> {
  const { rows } = await db.query(
    `SELECT coalesce(sum(i.total_minor), 0)::bigint
          - coalesce(sum(CASE WHEN i.written_off_on < $2::date THEN i.written_off_minor ELSE 0 END), 0)::bigint
          - coalesce((SELECT sum(x.gross_minor) FROM invoice_payments ip JOIN payments x ON x.id = ip.payment_id JOIN invoices j ON j.id = ip.invoice_id
                       WHERE ip.business_id = $1 AND ip.voided_at IS NULL AND x.voided_at IS NULL AND j.voided_at IS NULL AND j.issued_on < $2::date
                         AND app.local_date($1, x.occurred_at) < $2::date), 0)::bigint
          + coalesce((SELECT sum(r.amount_minor) FROM refunds r JOIN invoice_payments ip ON ip.payment_id = r.payment_id AND ip.voided_at IS NULL
                       JOIN payments x ON x.id = r.payment_id JOIN invoices j ON j.id = ip.invoice_id
                       WHERE r.business_id = $1 AND r.voided_at IS NULL AND x.voided_at IS NULL AND j.voided_at IS NULL AND j.issued_on < $2::date
                         AND app.local_date($1, r.occurred_at) < $2::date), 0)::bigint AS owed
       FROM invoices i
      WHERE i.business_id = $1 AND i.issued_at IS NOT NULL AND i.voided_at IS NULL AND i.issued_on < $2::date`,
    [businessId, asOf],
  );
  return Math.max(0, Number(rows[0]?.owed ?? 0));
}

/** True when the menu should offer Invoices: onboarding said so, or the business has some already. */
export function sendsInvoices(p: { sends_invoices?: boolean | null; business_type?: string | null; payment_channels?: string[] | null } | undefined, hasInvoices = false): boolean {
  if (hasInvoices) return true;
  if (p?.sends_invoices != null) return p.sends_invoices;
  return p?.business_type === "software" || p?.business_type === "creative" || (p?.payment_channels ?? []).includes("transfer");
}
