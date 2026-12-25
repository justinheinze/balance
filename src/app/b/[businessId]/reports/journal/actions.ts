"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { BooksLockedError } from "@/core/books-lock";
import { JournalError, postJournalEntry, voidJournalEntry, type NewJournalEntry } from "@/core/journal";
import { MoneyParseError, parseAmount } from "@/core/money";
import { can } from "@/core/roles";
import { ledger } from "@/lib/db";
import { businessBasics, requireMembership } from "@/lib/session";

export interface EntryState { error?: string }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Why an entry was refused, in words the person posting it can act on. */
function friendly(e: unknown): string {
  if (e instanceof JournalError || e instanceof BooksLockedError) return e.message;
  const m = e instanceof Error ? e.message : "";
  if (/row-level security|permission denied/.test(m)) return "Your role can't post or void journal entries.";
  if (/doesn't balance|at least two lines/.test(m)) return m;
  return "That couldn't be saved. Try again.";
}

/** Posts a journal entry from the form. Opening balances get their balancing line worked out here. */
export async function postEntry(businessId: string, _prev: EntryState, form: FormData): Promise<EntryState> {
  const m = await requireMembership(businessId);
  if (!can(m.role, "postJournal")) return { error: "Only an owner or bookkeeper can post a journal entry." };
  const { currency } = await businessBasics(m);
  const opening = form.get("opening") === "1";
  const lines: NewJournalEntry["lines"] = [];
  const count = Math.min(Number(form.get("lineCount") ?? 0) || 0, 100);
  try {
    for (let i = 0; i < count; i++) {
      const account = String(form.get(`line.${i}.account`) ?? "");
      const [debit, credit] = ["debit", "credit"].map((side) => {
        const typed = String(form.get(`line.${i}.${side}`) ?? "").trim();
        return typed ? parseAmount(typed, currency) : 0;
      }) as [number, number];
      if (!account && debit === 0 && credit === 0) continue;
      if (!account) return { error: `Line ${i + 1} has an amount but no account.` };
      if (debit < 0 || credit < 0) return { error: `Line ${i + 1}: enter the amount without a minus sign, on the debit or the credit side.` };
      if (debit !== 0 && credit !== 0) return { error: `Line ${i + 1} has both a debit and a credit. Use one side, or split it into two lines.` };
      if (debit === 0 && credit === 0) continue;
      lines.push({ account, debitMinor: debit, creditMinor: credit, note: String(form.get(`line.${i}.note`) ?? "").trim() || undefined });
    }
  } catch (e) {
    if (e instanceof MoneyParseError) return { error: "One of the amounts isn't a number. Enter amounts like 1,250.00." };
    throw e;
  }
  if (opening) {
    // Whatever the accounts held, less what was owed, is what the owner had in the business that day.
    const off = lines.reduce((t, l) => t + l.debitMinor - l.creditMinor, 0);
    if (off !== 0) lines.push({ account: "s:opening", debitMinor: off < 0 ? -off : 0, creditMinor: off > 0 ? off : 0 });
  }
  let id: string;
  try {
    id = await ledger.tx(m.actor, (db) => postJournalEntry(db, businessId, {
      entryOn: String(form.get("entryOn") ?? ""), memo: String(form.get("memo") ?? ""), opening, lines,
    }));
  } catch (e) {
    return { error: friendly(e) };
  }
  revalidatePath(`/b/${businessId}`, "layout");
  redirect(`/b/${businessId}/reports/journal/${id}?saved=posted`);
}

/** Voids a posted entry. It stays in the journal, struck through, and stops counting. */
export async function voidEntry(businessId: string, entryId: string, form: FormData) {
  const m = await requireMembership(businessId);
  const path = `/b/${businessId}/reports/journal/${entryId}`;
  if (!can(m.role, "postJournal") || !UUID.test(entryId)) redirect(`${path}?error=${encodeURIComponent("Only an owner or bookkeeper can void a journal entry.")}`);
  let error: string | null = null;
  try {
    await ledger.tx(m.actor, (db) => voidJournalEntry(db, businessId, entryId, String(form.get("reason") ?? "")));
  } catch (e) {
    error = friendly(e);
  }
  revalidatePath(`/b/${businessId}`, "layout");
  redirect(error ? `${path}?error=${encodeURIComponent(error)}` : `${path}?saved=voided`);
}
