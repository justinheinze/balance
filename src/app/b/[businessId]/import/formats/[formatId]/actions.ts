"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { checkEdit, FormatError, reimportRisk } from "@/core/import-formats";
import { can } from "@/core/roles";
import { ledger } from "@/lib/db";
import { requireMembership, whyNot } from "@/lib/session";

export interface SaveFormatState {
  error?: string;
  /** Saving would make files already imported come in again; asks the person to confirm. */
  risk?: string;
  saved?: boolean;
}

const ID = /^[0-9a-f-]{36}$/;

async function member(businessId: string) {
  const m = await requireMembership(businessId);
  if (!can(m.role, "importCsv")) throw new FormatError(whyNot(m, "Your role can't change import formats."));
  return m;
}

/** Saves a changed name and column choices. Applies to files imported from now on. */
export async function saveFormat(
  businessId: string,
  formatId: string,
  input: { name: string; settings: Record<string, unknown>; confirmed: boolean },
): Promise<SaveFormatState> {
  try {
    const m = await member(businessId);
    if (!ID.test(formatId)) throw new FormatError("That saved format no longer exists.");
    const name = String(input.name ?? "").trim().slice(0, 80);
    if (!name) throw new FormatError("Give this format a name.");
    return await ledger.tx(m.actor, async (db) => {
      const row = (await db.query(
        "SELECT settings FROM connections WHERE id = $1 AND business_id = $2 AND adapter_key = 'csv' AND status = 'active' FOR UPDATE",
        [formatId, businessId],
      )).rows[0];
      if (!row) throw new FormatError("That saved format no longer exists.");
      const { prev, next } = checkEdit(row.settings, input.settings);
      if (next.target === "bank_transactions") {
        const ok = await db.query("SELECT 1 FROM accounts WHERE id = $1 AND business_id = $2 AND archived_at IS NULL", [next.accountId, businessId]);
        if (!ok.rows[0]) throw new FormatError("Choose the account this statement is for.");
      }
      const risk = reimportRisk(prev, next);
      if (risk && !input.confirmed) return { risk };
      await db.query("UPDATE connections SET display_name = $3, settings = $4 WHERE id = $1 AND business_id = $2", [
        formatId, businessId, name, next,
      ]);
      revalidatePath(`/b/${businessId}/import`, "layout");
      return { saved: true };
    });
  } catch (e) {
    if (e instanceof FormatError) return { error: e.message };
    throw e;
  }
}

/** Stops offering a format for new files. Everything imported with it stays. */
export async function removeFormat(businessId: string, formatId: string): Promise<void> {
  const m = await member(businessId);
  if (ID.test(formatId)) {
    await ledger.tx(m.actor, (db) =>
      db.query("UPDATE connections SET status = 'disconnected' WHERE id = $1 AND business_id = $2 AND adapter_key = 'csv'", [formatId, businessId]),
    );
  }
  revalidatePath(`/b/${businessId}/import`, "layout");
  redirect(`/b/${businessId}/import?removed=1`);
}
