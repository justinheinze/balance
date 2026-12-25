"use server";
import { randomUUID } from "node:crypto";
import { redirect } from "next/navigation";
import { manualAdapter } from "@/adapters/manual";
import { AdapterInputError } from "@/core/adapter";
import { FilingError, fileEmailedReceipt } from "@/core/emailed-receipts";
import { manualConnection } from "@/core/ledger";
import { minorDigits, parseAmount, MoneyParseError } from "@/core/money";
import { AI_ERROR_MESSAGES, AiError } from "@/core/assist";
import { AssistanceError } from "@/core/assistance";
import { readReceipt, settleReceiptSuggestion, SURE } from "@/core/receipt-reading";
import { receiptDeps } from "@/lib/receipt-reading";
import { can } from "@/core/roles";
import { ledger } from "@/lib/db";
import { LimitError } from "@/core/limits";
import { countReceiptRead } from "@/lib/limits";
import { attachReceipt, receiptFile, receiptProblem } from "@/lib/receipts";
import { requireMembership, whyNot } from "@/lib/session";

export interface ExpenseState {
  ok?: boolean;
  error?: string;
  message?: string;
  /** The expense just saved, so the form can link to it. */
  expenseId?: string;
  entryId: string;
}

export async function recordExpense(businessId: string, prev: ExpenseState, form: FormData): Promise<ExpenseState> {
  const m = await requireMembership(businessId);
  if (!can(m.role, "recordExpense")) return { ...prev, error: whyNot(m, "Your role can't record expenses.") };
  const next = { entryId: randomUUID() };

  try {
    let vendorId = String(form.get("vendorId") ?? "");
    const newVendor = String(form.get("newVendor") ?? "").trim();
    // What the form needs from the books before it can be saved, asked in one trip.
    // A typed name that matches a vendor already on file is that vendor, not a new one
    // (the offline screen and receipt reading both type names).
    const [business, vendor] = await ledger.ask(m.actor, [
      { text: "SELECT currency FROM businesses WHERE id = $1", values: [businessId] },
      ...(!vendorId && newVendor ? [{
        text: "SELECT id FROM parties WHERE business_id = $1 AND type = 'vendor' AND voided_at IS NULL AND lower(display_name) = lower($2) ORDER BY created_at LIMIT 1",
        values: [businessId, newVendor],
      }] : []),
    ]);
    const currency = business!.rows[0].currency;
    if (vendor) vendorId = vendor.rows[0]?.id ?? "";
    const lineCount = Number(form.get("lineCount") ?? 1);
    const lines = [];
    for (let i = 0; i < lineCount; i++) {
      const amount = String(form.get(`line.${i}.amount`) ?? "").trim();
      if (!amount) continue;
      const pct = String(form.get(`line.${i}.businessUse`) ?? "100").trim() || "100";
      if (!/^\d{1,3}$/.test(pct) || Number(pct) > 100) return { ...prev, error: "Business use must be 0 to 100%." };
      const categoryId = String(form.get(`line.${i}.categoryId`) ?? "");
      lines.push({ amountMinor: Math.abs(parseAmount(amount, currency)), businessUseBps: Number(pct) * 100, ...(categoryId ? { categoryId } : {}) });
    }
    if (lines.length === 0) return { ...prev, error: "Enter at least one amount." };

    const file = receiptFile(form.get("receipt"));
    const problem = file && receiptProblem(file);
    if (problem) return { ...prev, error: problem };

    const accountId = String(form.get("accountId") ?? "");
    const memo = String(form.get("memo") ?? "").trim();
    const body = {
      entryType: "expense",
      entryId: prev.entryId,
      incurredOn: String(form.get("incurredOn")),
      ...(vendorId ? { vendorRef: `db:${vendorId}` } : newVendor ? { vendor: { name: newVendor } } : {}),
      ...(accountId ? { paymentAccountId: accountId } : {}),
      ...(memo ? { memo } : {}),
      lines,
    };
    const conn = manualConnection(businessId);
    const inputs = await manualAdapter.handleWebhook!({ headers: {}, body, authenticatedUserId: m.actor.userId }, conn);
    const res = await ledger.ingest(m.actor, manualAdapter, conn, inputs);
    if (res.failed.length) return { ...prev, error: res.failed[0]!.error };
    const expenseId = res.records.find((r) => r.type === "expense")?.id;
    if (!expenseId) return { ...next, ok: true, message: "Already saved." }; // identical resubmit

    const suggestionId = String(form.get("suggestionId") ?? "");
    if (/^[0-9a-f-]{36}$/.test(suggestionId)) {
      const totalMinor = lines.reduce((t, l) => t + l.amountMinor, 0);
      await ledger.tx(m.actor, (db) => settleReceiptSuggestion(db, m.actor, suggestionId, { totalMinor, date: body.incurredOn }));
    }

    const emailedId = String(form.get("emailedId") ?? "");
    if (/^[0-9a-f-]{36}$/.test(emailedId)) {
      try {
        await ledger.tx(m.actor, (db) => fileEmailedReceipt(db, m.actor, emailedId, expenseId));
      } catch (e) {
        if (!(e instanceof FilingError)) throw e;
        return { ...next, ok: true, expenseId, message: `Expense saved, but the emailed receipt wasn't attached. ${e.message}` };
      }
      redirect(`/b/${businessId}/expenses/emailed?filed=${expenseId}`);
    }

    try {
      if (file && !(await attachReceipt(m.actor, expenseId, file))) {
        return { ...next, ok: true, expenseId, message: "Expense saved, but the receipt didn't upload. Open the expense to try again." };
      }
    } catch (e) {
      if (!(e instanceof LimitError)) throw e;
      return { ...next, ok: true, expenseId, message: `Expense saved, without its receipt. ${e.message}` };
    }
    return { ...next, ok: true, expenseId, message: file ? "Expense and receipt saved." : "Expense saved. No receipt attached." };
  } catch (e) {
    if (e instanceof MoneyParseError) return { ...prev, error: "Enter amounts like 25.00." };
    if (e instanceof AdapterInputError) return { ...prev, error: e.message };
    if (e instanceof Error && /amount/i.test(e.message)) return { ...prev, error: e.message };
    throw e;
  }
}

export interface ReceiptFill {
  error?: string;
  suggestionId?: string;
  amount?: string;
  date?: string;
  vendorId?: string;
  vendor?: string;
  /** Fields the helper wasn't sure of, in words, for the "check these" note. */
  unsure?: string[];
  sentPhoto?: boolean;
}

/** Reads the chosen receipt and returns what to fill in. Nothing is saved to the books. */
export async function fillFromReceipt(businessId: string, form: FormData): Promise<ReceiptFill> {
  const m = await requireMembership(businessId);
  if (!can(m.role, "recordExpense")) return { error: whyNot(m, "Your role can't record expenses.") };
  const file = receiptFile(form.get("receipt"));
  if (!file) return { error: "Choose a photo or PDF first." };
  const problem = receiptProblem(file);
  if (problem) return { error: problem };
  try {
    await countReceiptRead(businessId);
    const r = await readReceipt(receiptDeps(), m.actor, { data: Buffer.from(await file.arrayBuffer()), contentType: file.type });
    const unsure = (["total", "date", "vendor"] as const)
      .filter((f) => !r.fields[f] || (r.fields[f]!.by === "choose" && r.fields[f]!.confidence! < SURE))
      .map((f) => ({ total: "the amount", date: "the date", vendor: "the vendor" })[f]);
    return {
      suggestionId: r.suggestionId,
      ...(r.totalMinor !== null ? { amount: (r.totalMinor / 10 ** minorDigits(r.currency)).toFixed(minorDigits(r.currency)) } : {}),
      ...(r.date ? { date: r.date } : {}),
      ...(r.vendorId ? { vendorId: r.vendorId } : r.vendor ? { vendor: r.vendor.slice(0, 120) } : {}),
      unsure,
      sentPhoto: r.sentPhoto,
    };
  } catch (e) {
    if (e instanceof AssistanceError || e instanceof LimitError) return { error: e.message };
    if (e instanceof AiError) return { error: AI_ERROR_MESSAGES[e.code] };
    throw e;
  }
}
