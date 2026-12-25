"use server";
import { revalidatePath } from "next/cache";
import { addCategory, CategoryError, confirmTaxLine, setArchived, updateCategory } from "@/core/categories";
import { can } from "@/core/roles";
import { ledger } from "@/lib/db";
import { requireMembership, whyNot } from "@/lib/session";

export interface CategoryState {
  error?: string;
  message?: string;
  round: number;
}

type Db = Parameters<Parameters<typeof ledger.tx>[1]>[0];

async function run(businessId: string, prev: CategoryState, message: string, fn: (db: Db) => Promise<unknown>): Promise<CategoryState> {
  const m = await requireMembership(businessId);
  if (!can(m.role, "editCategories")) return { ...prev, message: undefined, error: whyNot(m, "Your role can't edit categories.") };
  try {
    await ledger.tx(m.actor, fn);
  } catch (e) {
    if (e instanceof CategoryError) return { ...prev, message: undefined, error: e.message };
    throw e;
  }
  revalidatePath(`/b/${businessId}`, "layout");
  return { round: prev.round + 1, message };
}

const text = (form: FormData, key: string) => String(form.get(key) ?? "");

export async function saveCategory(businessId: string, id: string, prev: CategoryState, form: FormData): Promise<CategoryState> {
  const intent = text(form, "intent");
  if (intent === "confirm") return run(businessId, prev, "Tax line confirmed.", (db) => confirmTaxLine(db, businessId, id));
  if (intent === "archive") return run(businessId, prev, "Archived.", (db) => setArchived(db, businessId, id, true));
  if (intent === "restore") return run(businessId, prev, "Restored.", (db) => setArchived(db, businessId, id, false));
  return run(businessId, prev, "Saved.", (db) =>
    updateCategory(db, businessId, id, { name: text(form, "name"), taxLineCode: text(form, "taxLineCode"), taxLineLabel: text(form, "taxLineLabel") }),
  );
}

export async function createCategory(businessId: string, prev: CategoryState, form: FormData): Promise<CategoryState> {
  const type = text(form, "type") === "income" ? "income" : "expense";
  return run(businessId, prev, `Added “${text(form, "name").trim()}”.`, (db) =>
    addCategory(db, businessId, { name: text(form, "name"), type, taxLineCode: text(form, "taxLineCode"), taxLineLabel: text(form, "taxLineLabel") }),
  );
}
