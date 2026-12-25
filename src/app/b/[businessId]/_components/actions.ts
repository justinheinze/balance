"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { BooksLockedError } from "@/core/books-lock";
import { CorrectionError, setCategory, voidRecord, type LineTable } from "@/core/corrections";
import { can } from "@/core/roles";
import { ledger } from "@/lib/db";
import { requireMembership, whyNot } from "@/lib/session";

export interface FixState {
  error?: string;
  message?: string;
}

const UUID = /^[0-9a-f-]{36}$/;

/** Changes the category of one payment line, expense line or fee. */
export async function setCategoryAction(businessId: string, table: LineTable, recordId: string, _prev: FixState, form: FormData): Promise<FixState> {
  const m = await requireMembership(businessId);
  if (!can(m.role, "editCategories")) return { error: whyNot(m, "Your role can't change categories.") };
  const categoryId = String(form.get("categoryId") ?? "");
  if (!UUID.test(categoryId) || !UUID.test(recordId)) return { error: "Choose a category from the list." };
  try {
    await ledger.tx(m.actor, (db) => setCategory(db, businessId, m.actor.userId, table, recordId, categoryId));
  } catch (e) {
    if (e instanceof CorrectionError || e instanceof BooksLockedError) return { error: e.message };
    throw e;
  }
  revalidatePath(`/b/${businessId}`, "layout");
  return { message: "Saved." };
}

/** Voids a payment or expense, then returns to its list. */
export async function voidAction(businessId: string, table: "payments" | "expenses", id: string, _prev: FixState, form: FormData): Promise<FixState> {
  const m = await requireMembership(businessId);
  if (!can(m.role, "recordExpense")) return { error: whyNot(m, "Your role can't void entries.") };
  try {
    await ledger.tx(m.actor, (db) => voidRecord(db, businessId, m.actor.userId, table, id, String(form.get("reason") ?? "")));
  } catch (e) {
    if (e instanceof CorrectionError || e instanceof BooksLockedError) return { error: e.message };
    throw e;
  }
  revalidatePath(`/b/${businessId}`, "layout");
  redirect(`/b/${businessId}/${table}?voided=1`);
}
