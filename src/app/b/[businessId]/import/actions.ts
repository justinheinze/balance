"use server";
import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { getAdapter } from "@/adapters/registry";
import { CsvMapping } from "@/adapters/csv/mapping";
import { AdapterInputError, type Connection } from "@/core/adapter";
import { importFile, previewFile, type ImportOutcome, type ImportPreview } from "@/core/import";
import { can } from "@/core/roles";
import { ledger } from "@/lib/db";
import { requireMembership, whyNot } from "@/lib/session";
import { AI_ERROR_MESSAGES, AiError } from "@/core/assist";
import { AssistanceError } from "@/core/assistance";
import { FIELDS, type Target } from "@/core/import-fields";
import { flatColumns, guessMapping, settleMappingGuess } from "@/core/import-mapping-guess";
import { aiDeps } from "@/lib/assistance";

const MAX_FILE_BYTES = 5 * 1024 * 1024;
const ACCOUNT_TYPES = ["checking", "savings", "credit_card", "processor_balance", "cash_drawer", "other"];

export interface ImportState {
  error?: string;
  preview?: ImportPreview;
  outcome?: ImportOutcome;
}

class UserError extends Error {}

interface Request {
  file: { name: string; text: string };
  /** A saved format, or the pieces of a new one. */
  saved?: Connection;
  settings?: Record<string, unknown>;
  name?: string;
  newAccount?: { nickname: string; type: string };
}

async function read(businessId: string, form: FormData) {
  const m = await requireMembership(businessId);
  if (!can(m.role, "importCsv")) throw new UserError(whyNot(m, "Your role can't import files."));
  const f = form.get("file");
  if (!(f instanceof File) || f.size === 0) throw new UserError("Choose a CSV file first.");
  if (f.size > MAX_FILE_BYTES) throw new UserError("Files can be up to 5 MB. Split a larger export by date range.");
  const req: Request = { file: { name: f.name, text: await f.text() } };

  const formatId = String(form.get("formatId") ?? "");
  if (formatId) {
    const row = await ledger.tx(m.actor, async (db) =>
      (
        await db.query(
          "SELECT id, settings, sync_cursor FROM connections WHERE id = $1 AND business_id = $2 AND adapter_key = 'csv' AND status = 'active'",
          [formatId, businessId],
        )
      ).rows[0],
    );
    if (!row) throw new UserError("That saved format no longer exists.");
    req.saved = { id: row.id, businessId, adapterKey: "csv", settings: row.settings, syncCursor: row.sync_cursor };
    return { m, req };
  }

  let settings: Record<string, unknown>;
  try {
    settings = JSON.parse(String(form.get("mapping") ?? ""));
  } catch {
    throw new UserError("The column choices didn't come through. Reload the page and try again.");
  }
  req.name = String(form.get("name") ?? "").trim().slice(0, 80);
  if (!req.name) throw new UserError("Give this format a name, so you can reuse it next time.");
  if (settings.target === "bank_transactions" && !settings.accountId) {
    const nickname = String(form.get("accountNickname") ?? "").trim();
    const type = String(form.get("accountType") ?? "");
    if (!nickname || !ACCOUNT_TYPES.includes(type)) throw new UserError("Choose the account this statement is for, or name a new one.");
    if (nickname.length > 60 || /\d{5,}/.test(nickname)) throw new UserError("Use a short nickname for the account, not its number.");
    req.newAccount = { nickname, type };
    settings.accountId = randomUUID(); // placeholder until the account is created on import
  }
  const parsed = CsvMapping.safeParse(settings);
  if (!parsed.success) throw new UserError("Some required columns aren't chosen yet. Fill in every field marked required.");
  req.settings = settings;
  return { m, req };
}

async function guarded(fn: () => Promise<ImportState>): Promise<ImportState> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof UserError || e instanceof AdapterInputError) return { error: e.message };
    throw e;
  }
}

/** Reads the file with the chosen format and reports what would be imported. Saves nothing. */
export async function previewImport(businessId: string, form: FormData): Promise<ImportState> {
  return guarded(async () => {
    const { m, req } = await read(businessId, form);
    const business = await ledger.tx(m.actor, (db) => ledger.businessContext(db, m.actor));
    const conn = req.saved ?? { id: null, businessId, adapterKey: "csv", settings: req.settings!, syncCursor: null };
    return { preview: await previewFile(getAdapter("csv"), req.file, conn, business) };
  });
}

/** Imports the file. A new format (and a new account, if one was named) is saved first. */
export async function runImport(businessId: string, form: FormData): Promise<ImportState> {
  return guarded(async () => {
    const { m, req } = await read(businessId, form);
    const adapter = getAdapter("csv");
    let conn = req.saved;
    if (!conn) {
      // Refuse before saving anything if the file can't be read with these choices.
      const business = await ledger.tx(m.actor, (db) => ledger.businessContext(db, m.actor));
      const check = await previewFile(adapter, req.file, { id: null, businessId, adapterKey: "csv", settings: req.settings!, syncCursor: null }, business);
      if (check.ready === 0) throw new UserError("None of the rows could be read with these column choices, so nothing was imported.");
      if (req.newAccount) req.settings!.accountId = await ledger.createAccount(m.actor, req.newAccount);
      conn = await ledger.createConnection(m.actor, "csv", req.name!, req.settings!);
    }
    const outcome = await importFile(ledger, m.actor, adapter, req.file, conn);
    const suggestionId = String(form.get("suggestionId") ?? "");
    if (req.settings && /^[0-9a-f-]{36}$/.test(suggestionId)) {
      const chosen = flatColumns(req.settings.columns as Record<string, unknown>);
      await ledger.tx(m.actor, (db) => settleMappingGuess(db, m.actor, suggestionId, chosen));
    }
    revalidatePath(`/b/${businessId}`, "layout");
    return { outcome };
  });
}

export interface GuessState {
  error?: string;
  suggestionId?: string;
  columns?: Record<string, string>;
}

/** Asks the column helper which column is which. Only headers and the shape of values leave two pans. */
export async function guessColumnsAction(
  businessId: string,
  input: { target: string; fieldKeys: string[]; headers: string[]; rows: Record<string, string>[] },
): Promise<GuessState> {
  const m = await requireMembership(businessId);
  if (!can(m.role, "importCsv")) return { error: whyNot(m, "Your role can't import files.") };
  if (!(input.target in FIELDS) || !Array.isArray(input.headers) || !Array.isArray(input.rows) || !Array.isArray(input.fieldKeys)) {
    return { error: "Choose what the file contains first." };
  }
  const str = (v: unknown) => String(v ?? "").slice(0, 200);
  const headers = input.headers.slice(0, 40).map(str);
  const rows = input.rows.slice(0, 20).map((r) => Object.fromEntries(headers.map((h) => [h, str(r?.[h])])));
  try {
    const g = await guessMapping(aiDeps(), m.actor, { target: input.target as Target, fieldKeys: input.fieldKeys.slice(0, 30).map(str), headers, rows });
    return { suggestionId: g.suggestionId, columns: g.columns };
  } catch (e) {
    if (e instanceof AssistanceError) return { error: e.message };
    if (e instanceof AiError) return { error: AI_ERROR_MESSAGES[e.code] };
    throw e;
  }
}
