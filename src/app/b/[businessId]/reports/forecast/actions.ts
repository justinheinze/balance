"use server";
import { redirect } from "next/navigation";
import { BalanceError, setAccountBalance } from "@/core/forecast";
import { parseAmount } from "@/core/money";
import { can } from "@/core/roles";
import { ledger } from "@/lib/db";
import { requireMembership } from "@/lib/session";

/** Record what the bank says an account holds, as of a day. */
export async function saveBalance(businessId: string, accountId: string, form: FormData): Promise<void> {
  const m = await requireMembership(businessId);
  const back = `/b/${businessId}/reports/forecast`;
  if (!can(m.role, "recordExpense")) redirect(back);
  const on = String(form.get("on") ?? "");
  let problem = "";
  try {
    const currency = (await ledger.tx(m.actor, (db) => db.query("SELECT currency FROM businesses WHERE id = $1", [businessId]))).rows[0].currency as string;
    const minor = parseAmount(String(form.get("balance") ?? ""), currency);
    await ledger.tx(m.actor, (db) => setAccountBalance(db, businessId, accountId, minor, on));
  } catch (e) {
    problem = e instanceof BalanceError ? e.message : "Give the balance as an amount, like 4,250.00.";
  }
  redirect(problem ? `${back}?problem=${encodeURIComponent(problem)}#balances` : back);
}
