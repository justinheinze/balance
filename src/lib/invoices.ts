import "server-only";
import { after } from "next/server";
import { invoiceViewed } from "./kept";
import { DateTime } from "luxon";
import { manualAdapter } from "@/adapters/manual";
import { AdapterInputError } from "@/core/adapter";
import { invoiceEmail, toView, type InvoiceView } from "@/core/invoice-doc";
import { InvoiceError, invoiceDetail, markSent, recordInvoicePaymentWith, type InvoiceDetail } from "@/core/invoices";
import { manualConnection, type Actor } from "@/core/ledger";
import { ledger, pool } from "./db";
import { LimitError } from "@/core/limits";
import { emailConfigured, sendEmail } from "./email";
import { countInvoiceEmail } from "./limits";

// The parts of invoicing that go through the ledger pipeline (a new client,
// a payment recorded from an invoice) or out of the app (email).

/** The business's local date today. */
export async function businessToday(actor: Actor): Promise<string> {
  const tz = (await ledger.tx(actor, (db) => db.query("SELECT time_zone FROM businesses WHERE id = $1", [actor.businessId]))).rows[0].time_zone as string;
  return DateTime.now().setZone(tz).toISODate()!;
}

/** Adds a client by name (and email), the way the payment form does. Returns the party id. */
export async function addClient(actor: Actor, entryId: string, name: string, email: string | null): Promise<string> {
  const conn = manualConnection(actor.businessId);
  try {
    const inputs = await manualAdapter.handleWebhook!({
      headers: {}, authenticatedUserId: actor.userId,
      body: { entryType: "party", entryId, partyType: "client", party: { name, ...(email ? { email } : {}) } },
    }, conn);
    const res = await ledger.ingest(actor, manualAdapter, conn, inputs);
    if (res.failed.length) throw new InvoiceError(res.failed[0]!.error);
    const rec = res.records.find((r) => r.type === "party");
    if (rec) return rec.id;
    // Saved before (a double-tapped Save): find it by its entry id.
    const again = await ledger.tx(actor, (db) => db.query("SELECT id FROM parties WHERE business_id = $1 AND source = 'manual' AND external_id = $2", [actor.businessId, entryId]));
    if (!again.rows[0]) throw new InvoiceError("Couldn't add that client. Try again.");
    return again.rows[0].id;
  } catch (e) {
    if (e instanceof AdapterInputError) throw new InvoiceError("Give the client a name, and an email like name@example.com if you add one.");
    throw e;
  }
}

/** Records money received against an invoice (see recordInvoicePaymentWith). */
export async function recordInvoicePayment(actor: Actor, invoiceId: string, p: { entryId: string; on: string; amountMinor: number; tender: string }): Promise<void> {
  await recordInvoicePaymentWith(ledger, manualAdapter, actor, invoiceId, p, await businessToday(actor));
}

/** The invoice as the client will see it, from the member's own view. */
export function viewOf(d: InvoiceDetail, business: string, s: { fromDetails: string | null; paymentInstructions: string | null }): InvoiceView {
  return {
    business, currency: d.currency, number: d.number ?? "Draft", issuedOn: d.issuedOn, dueOn: d.dueOn, client: d.client, note: d.note,
    subtotalMinor: d.subtotalMinor, taxMinor: d.taxMinor, totalMinor: d.totalMinor,
    taxName: d.salesTax?.name ?? null, taxMilliPct: d.salesTax?.milliPct ?? null,
    fromDetails: s.fromDetails, paymentInstructions: s.paymentInstructions, writtenOff: Boolean(d.writtenOff), paidMinor: d.paidMinor,
    lines: d.lines.map((l) => ({ description: l.description, quantityMilli: l.quantityMilli, unitMinor: l.unitMinor, amountMinor: l.amountMinor, taxable: l.taxable })),
  };
}

/** The client's view through their link, or null. Marks it viewed when `seen`. Needs no member. */
export async function invoiceByLink(key: string, seen: boolean): Promise<InvoiceView | null> {
  if (!/^[a-z0-9]{24,40}$/.test(key)) return null;
  const { rows } = await pool.query("SELECT app.invoice_by_link($1) AS v", [key]);
  if (!rows[0]?.v) return null;
  if (seen) {
    await pool.query("SELECT app.invoice_link_viewed($1)", [key]);
    // Once the page has gone out, drop the kept invoice screens so "opened by
    // the client" shows on the member's next look (it can't be done mid-page).
    after(invoiceViewed);
  }
  return toView(rows[0].v);
}

/** Emails the invoice's link to the client. False when email isn't set up or wasn't accepted. */
export async function emailInvoice(actor: Actor, invoiceId: string, to: string, origin: string, reminder: boolean): Promise<boolean> {
  if (!emailConfigured()) return false;
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(to)) throw new InvoiceError("Give the client's email, like name@example.com.");
  const today = await businessToday(actor);
  const { d, link, replyTo } = await ledger.tx(actor, async (db) => {
    const d = await invoiceDetail(db, actor.businessId, invoiceId, today);
    if (!d || !d.issued || d.voided) throw new InvoiceError("Issue the invoice before sending it.");
    const replyTo = (await db.query("SELECT reply_to FROM invoice_settings WHERE business_id = $1", [actor.businessId])).rows[0]?.reply_to ?? null;
    return { d, link: `${origin}/i/${d.linkKey}`, replyTo: replyTo as string | null };
  });
  const view = await invoiceByLink(d.linkKey, false);
  if (!view) return false;
  // A host may limit how many invoices a business emails a month (src/core/limits.ts).
  try {
    await countInvoiceEmail(actor.businessId);
  } catch (e) {
    throw e instanceof LimitError ? new InvoiceError(e.message) : e;
  }
  const ok = await sendEmail(to, { ...invoiceEmail(view, link, { reminder, today }), fromName: view.business, ...(replyTo ? { replyTo } : {}) });
  if (ok) await ledger.tx(actor, (db) => markSent(db, actor.businessId, invoiceId, to, reminder));
  return ok;
}
