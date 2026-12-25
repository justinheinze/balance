"use server";
import { randomUUID } from "node:crypto";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { BooksLockedError } from "@/core/books-lock";
import {
  InvoiceError, INVOICE_LINE_KINDS, issueInvoice, linkPayment, loadInvoiceSettings, parseQuantity, saveDraft, saveInvoiceSettings,
  unlinkPayment, voidInvoice, writeOff, type InvoiceLineInput,
} from "@/core/invoices";
import { MoneyParseError, parseAmount } from "@/core/money";
import { can } from "@/core/roles";
import { ledger } from "@/lib/db";
import { appOrigin } from "@/lib/feeds";
import { addClient, businessToday, emailInvoice, recordInvoicePayment } from "@/lib/invoices";
import { requireMembership, whyNot } from "@/lib/session";

export type InvoiceFormState = { error?: string };

async function member(businessId: string) {
  const m = await requireMembership(businessId);
  if (!can(m.role, "manageInvoices")) throw new InvoiceError(whyNot(m, "Your role can't change invoices."));
  return m;
}

const words = (e: unknown): string | null =>
  e instanceof InvoiceError || e instanceof BooksLockedError ? e.message : e instanceof MoneyParseError ? "Give prices as amounts, like 125.00." : null;

/** Saves a new invoice or a draft's changes, and issues it when asked. */
export async function saveInvoice(businessId: string, invoiceId: string | null, _prev: InvoiceFormState, form: FormData): Promise<InvoiceFormState> {
  let id: string;
  try {
    const m = await member(businessId);
    const currency = (await ledger.tx(m.actor, (db) => db.query("SELECT currency FROM businesses WHERE id = $1", [businessId]))).rows[0].currency as string;
    let raw: unknown;
    try { raw = JSON.parse(String(form.get("lines") ?? "[]")); } catch { raw = []; }
    const lines: InvoiceLineInput[] = (Array.isArray(raw) ? raw : []).slice(0, 200).map((l: Record<string, unknown>) => {
      const quantityMilli = parseQuantity(String(l.quantity ?? ""));
      if (quantityMilli === null) throw new InvoiceError("Every line needs a quantity, like 1 or 2.5.");
      const price = String(l.price ?? "").trim();
      if (!price) throw new InvoiceError("Every line needs a price.");
      const kind = INVOICE_LINE_KINDS.find((k) => k === l.kind) ?? "service";
      const categoryId = typeof l.categoryId === "string" && /^[0-9a-f-]{36}$/.test(l.categoryId) ? l.categoryId : null;
      return { kind, description: String(l.description ?? ""), quantityMilli, unitMinor: parseAmount(price, currency), categoryId, taxable: l.taxable === true };
    });
    let partyId = String(form.get("clientId") ?? "");
    if (!partyId) {
      const name = String(form.get("newClientName") ?? "").trim();
      if (!name) throw new InvoiceError("Pick who the invoice is for, or type a new client's name.");
      const email = String(form.get("newClientEmail") ?? "").trim() || null;
      const entryId = String(form.get("entryId") ?? "");
      partyId = await addClient(m.actor, /^[0-9a-f-]{36}$/.test(entryId) ? entryId : randomUUID(), name, email);
    }
    const input = {
      partyId, issuedOn: String(form.get("issuedOn") ?? ""), dueOn: String(form.get("dueOn") ?? ""),
      salesTaxRateId: String(form.get("salesTaxRateId") ?? "") || null, note: String(form.get("note") ?? "") || null, lines,
    };
    const issue = form.get("intent") === "issue";
    id = await ledger.tx(m.actor, async (db) => {
      const saved = await saveDraft(db, businessId, input, invoiceId ?? undefined);
      if (issue) await issueInvoice(db, businessId, saved);
      return saved;
    });
  } catch (e) {
    const w = words(e);
    if (w) return { error: w };
    throw e;
  }
  revalidatePath(`/b/${businessId}/invoices`);
  redirect(`/b/${businessId}/invoices/${id}`);
}

/** Runs one change on an invoice and comes back to it, with a problem in the address when there is one. */
async function onInvoice(businessId: string, invoiceId: string, fn: (m: Awaited<ReturnType<typeof member>>) => Promise<string | void>, anchor = ""): Promise<never> {
  const back = `/b/${businessId}/invoices/${invoiceId}`;
  let note = "";
  try {
    note = (await fn(await member(businessId))) ?? "";
  } catch (e) {
    const w = words(e);
    if (!w) throw e;
    redirect(`${back}?problem=${encodeURIComponent(w)}${anchor}`);
  }
  revalidatePath(back);
  redirect(note ? `${back}?done=${encodeURIComponent(note)}` : back);
}

export async function issueDraft(businessId: string, invoiceId: string): Promise<void> {
  await onInvoice(businessId, invoiceId, async (m) => {
    const n = await ledger.tx(m.actor, (db) => issueInvoice(db, businessId, invoiceId));
    return `Issued as ${n}.`;
  });
}

export async function sendInvoice(businessId: string, invoiceId: string, reminder: boolean, form: FormData): Promise<void> {
  await onInvoice(businessId, invoiceId, async (m) => {
    const to = String(form.get("to") ?? "").trim();
    const ok = await emailInvoice(m.actor, invoiceId, to, await appOrigin(), reminder);
    if (!ok) throw new InvoiceError("The email didn't go out. Email may not be set up for this copy of two pans: copy the link or download the PDF and send it yourself.");
    return reminder ? `Reminder sent to ${to}.` : `Sent to ${to}.`;
  }, "#send");
}

export async function recordPaymentOnInvoice(businessId: string, invoiceId: string, form: FormData): Promise<void> {
  await onInvoice(businessId, invoiceId, async (m) => {
    const currency = (await ledger.tx(m.actor, (db) => db.query("SELECT currency FROM businesses WHERE id = $1", [businessId]))).rows[0].currency as string;
    const amountMinor = parseAmount(String(form.get("amount") ?? ""), currency);
    const entryId = String(form.get("entryId") ?? "");
    await recordInvoicePayment(m.actor, invoiceId, {
      entryId: /^[0-9a-f-]{36}$/.test(entryId) ? entryId : randomUUID(), on: String(form.get("on") ?? ""), amountMinor, tender: String(form.get("tender") ?? ""),
    });
    return "Payment recorded.";
  }, "#paid");
}

export async function linkExistingPayment(businessId: string, invoiceId: string, form: FormData): Promise<void> {
  await onInvoice(businessId, invoiceId, async (m) => {
    const paymentId = String(form.get("paymentId") ?? "");
    if (!/^[0-9a-f-]{36}$/.test(paymentId)) throw new InvoiceError("Pick the payment.");
    await ledger.tx(m.actor, (db) => linkPayment(db, businessId, invoiceId, paymentId, null));
    return "Payment matched to this invoice.";
  }, "#paid");
}

export async function unlinkInvoicePayment(businessId: string, invoiceId: string, linkId: string): Promise<void> {
  await onInvoice(businessId, invoiceId, async (m) => {
    await ledger.tx(m.actor, (db) => unlinkPayment(db, businessId, linkId));
    return "Payment unlinked. It's still in your payments.";
  }, "#paid");
}

export async function writeOffInvoice(businessId: string, invoiceId: string, form: FormData): Promise<void> {
  await onInvoice(businessId, invoiceId, async (m) => {
    const today = await businessToday(m.actor);
    await ledger.tx(m.actor, (db) => writeOff(db, businessId, invoiceId, String(form.get("on") ?? ""), String(form.get("note") ?? "") || null, today));
    return "Written off.";
  });
}

export async function undoWriteOff(businessId: string, invoiceId: string): Promise<void> {
  await onInvoice(businessId, invoiceId, async (m) => {
    const today = await businessToday(m.actor);
    await ledger.tx(m.actor, (db) => writeOff(db, businessId, invoiceId, null, null, today));
    return "Open again.";
  });
}

export async function voidOne(businessId: string, invoiceId: string, form: FormData): Promise<void> {
  await onInvoice(businessId, invoiceId, async (m) => {
    await ledger.tx(m.actor, (db) => voidInvoice(db, businessId, invoiceId, String(form.get("reason") ?? "") || null));
    return "Voided.";
  });
}

export type SettingsState = { error?: string; saved?: boolean };

export async function saveSettings(businessId: string, _prev: SettingsState, form: FormData): Promise<SettingsState> {
  try {
    const m = await member(businessId);
    await ledger.tx(m.actor, async (db) => {
      const cur = await loadInvoiceSettings(db, businessId);
      const num = (k: string, d: number) => { const v = String(form.get(k) ?? "").trim(); return v === "" ? d : Number(v); };
      await saveInvoiceSettings(db, businessId, {
        fromDetails: String(form.get("fromDetails") ?? "") || null,
        paymentInstructions: String(form.get("paymentInstructions") ?? "") || null,
        replyTo: String(form.get("replyTo") ?? "").trim() || null,
        dueDays: num("dueDays", cur.dueDays),
        numberPrefix: String(form.get("numberPrefix") ?? cur.numberPrefix).trim(),
        nextNumber: num("nextNumber", cur.nextNumber),
      });
    });
  } catch (e) {
    const w = words(e);
    if (w) return { error: w };
    throw e;
  }
  revalidatePath(`/b/${businessId}/invoices`);
  return { saved: true };
}
