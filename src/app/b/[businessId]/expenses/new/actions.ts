"use server";
import { randomUUID } from "node:crypto";
import { manualAdapter } from "@/adapters/manual";
import { AdapterInputError } from "@/core/adapter";
import { manualConnection } from "@/core/ledger";
import { parseAmount } from "@/core/money";
import { can } from "@/core/roles";
import { ledger } from "@/lib/db";
import { attachReceipt, receiptFile, receiptProblem } from "@/lib/receipts";
import { requireMembership } from "@/lib/session";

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
  if (!can(m.role, "recordExpense")) return { ...prev, error: "Your role can't record expenses." };
  const next = { entryId: randomUUID() };

  try {
    const currency = await ledger.tx(m.actor, async (db) => (await db.query("SELECT currency FROM businesses WHERE id = $1", [businessId])).rows[0].currency);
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

    const vendorId = String(form.get("vendorId") ?? "");
    const newVendor = String(form.get("newVendor") ?? "").trim();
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

    if (file && !(await attachReceipt(m.actor, expenseId, file))) {
      return { ...next, ok: true, expenseId, message: "Expense saved, but the receipt didn't upload. Open the expense to try again." };
    }
    return { ...next, ok: true, expenseId, message: file ? "Expense and receipt saved." : "Expense saved. No receipt attached." };
  } catch (e) {
    if (e instanceof AdapterInputError || (e instanceof Error && e.name === "MoneyParseError")) return { ...prev, error: e.message };
    if (e instanceof Error && /amount/i.test(e.message)) return { ...prev, error: e.message };
    throw e;
  }
}
