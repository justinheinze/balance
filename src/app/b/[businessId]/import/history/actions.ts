"use server";
import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { listAdapters } from "@/adapters/registry";
import { manualAdapter } from "@/adapters/manual";
import { AdapterInputError, type Adapter, type Connection, type UploadedFile } from "@/core/adapter";
import {
  guessChoice, HISTORY_ACCOUNT_TYPES, HistoryChoice, HistoryEntry, HistorySettings, recordHistory, summarizeHistory,
  type CategoryOption, type HistorySummary, type RecordProgress,
} from "@/core/history";
import { manualConnection, type Actor } from "@/core/ledger";
import { can } from "@/core/roles";
import { ledger } from "@/lib/db";
import { requireMembership, whyNot } from "@/lib/session";

const MAX_FILE_BYTES = 5 * 1024 * 1024;
const MAX_TOTAL_BYTES = 11 * 1024 * 1024; // the server takes 12 MB a request
const DATE_ORDERS = ["auto", "mdy", "dmy", "ymd"] as const;

class UserError extends Error {}

export interface HistoryReadState {
  error?: string;
  summary?: HistorySummary & {
    notes: string[];
    /** The saved choice, or a guess, for each category. */
    choices: Record<string, HistoryChoice>;
    /** Categories whose choice was saved from an earlier file, not guessed. */
    saved: string[];
    /** two pans accounts already chosen for accounts seen in an earlier file. */
    savedAccounts: Record<string, string>;
  };
}

export interface HistoryImportState {
  error?: string;
  outcome?: { rows: number; added: number; alreadyImported: number; problems: string[] };
}

function historyAdapter(): Adapter {
  const a = listAdapters().find((x) => x.history && x.parseFile);
  if (!a) throw new UserError("This copy of two pans can't read history files.");
  return a;
}

async function savedConnection(actor: Actor): Promise<Connection | null> {
  const row = await ledger.tx(actor, async (db) =>
    (await db.query(
      "SELECT id, settings, sync_cursor FROM connections WHERE business_id = $1 AND adapter_key = $2 AND status = 'active' ORDER BY created_at LIMIT 1",
      [actor.businessId, historyAdapter().key],
    )).rows[0],
  );
  return row ? { id: row.id, businessId: actor.businessId, adapterKey: historyAdapter().key, settings: row.settings ?? {}, syncCursor: row.sync_cursor } : null;
}

async function read(businessId: string, form: FormData) {
  const m = await requireMembership(businessId);
  if (!can(m.role, "importCsv")) throw new UserError(whyNot(m, "Your role can't import files."));
  const files: UploadedFile[] = [];
  let total = 0;
  for (const f of form.getAll("files")) {
    if (!(f instanceof File) || f.size === 0) continue;
    if (f.size > MAX_FILE_BYTES) throw new UserError(`${f.name} is over 5 MB. Export it by date range in parts.`);
    total += f.size;
    files.push({ name: f.name.slice(0, 120), text: await f.text() });
  }
  if (files.length === 0) throw new UserError("Choose one or more files first.");
  if (total > MAX_TOTAL_BYTES) throw new UserError("Upload up to 11 MB at a time. Bring in the rest of the files after these.");
  const dateOrder = DATE_ORDERS.find((d) => d === form.get("dateOrder")) ?? "auto";
  return { m, files, dateOrder };
}

async function categoryOptions(actor: Actor): Promise<CategoryOption[]> {
  return ledger.tx(actor, async (db) =>
    (await db.query("SELECT id, name, type FROM categories WHERE business_id = $1 AND archived_at IS NULL ORDER BY sort_order, name", [actor.businessId])).rows,
  );
}

async function parseAll(adapter: Adapter, files: UploadedFile[], conn: Connection, actor: Actor) {
  const business = await ledger.tx(actor, (db) => ledger.businessContext(db, actor));
  const out = [];
  for (const f of files) out.push({ file: f, inputs: await adapter.parseFile!(f, conn, business) });
  return out;
}

async function guarded<T extends { error?: string }>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof UserError || e instanceof AdapterInputError) return { error: e.message } as T;
    if (e instanceof z.ZodError) return { error: "Something in these files couldn't be read. Check they're QIF or OFX exports." } as T;
    throw e;
  }
}

/** Reads the files and lists their accounts and categories with a guess for each. Saves nothing. */
export async function readHistory(businessId: string, form: FormData): Promise<HistoryReadState> {
  return guarded<HistoryReadState>(async () => {
    const { m, files, dateOrder } = await read(businessId, form);
    const adapter = historyAdapter();
    const saved = await savedConnection(m.actor);
    const settings = HistorySettings.parse(saved?.settings ?? {});
    const conn: Connection = { id: saved?.id ?? randomUUID(), businessId, adapterKey: adapter.key, settings: { ...settings, dateOrder }, syncCursor: null };
    const parsed = await parseAll(adapter, files, conn, m.actor);
    const entries = parsed.flatMap((p) => p.inputs.map((i) => HistoryEntry.parse(i.payload)));
    if (entries.length === 0) throw new UserError("These files have no transactions two pans can bring in.");
    const summary = summarizeHistory(entries);
    const options = await categoryOptions(m.actor);
    const ids = new Set(options.map((o) => o.id));
    const choices: Record<string, HistoryChoice> = {};
    const kept: string[] = [];
    for (const c of summary.categories) {
      const before = settings.categoryMap[c.key];
      if (before && (!before.startsWith("cat:") || ids.has(before.slice(4)))) {
        choices[c.key] = before;
        kept.push(c.key);
      } else choices[c.key] = guessChoice(c, options);
    }
    const notes = files.flatMap((f) => (adapter.fileNotes?.(f) ?? []).map((n) => (files.length > 1 ? `${f.name}: ${n}` : n)));
    const savedAccounts = Object.fromEntries(summary.accounts.filter((a) => settings.accountMap[a.key]).map((a) => [a.key, settings.accountMap[a.key]!]));
    return { summary: { ...summary, notes, choices, saved: kept, savedAccounts } };
  });
}

const AccountChoice = z.union([
  z.object({ use: z.uuid() }),
  z.object({
    create: z.object({
      nickname: z.string().trim().min(1, "Give each new account a nickname.").max(60).refine((n) => !/\d{5,}/.test(n), "Use a nickname for each account, not its number."),
      type: z.enum(HISTORY_ACCOUNT_TYPES),
    }),
  }),
  z.literal("skip"),
]);
const Choices = z.object({
  accounts: z.record(z.string().max(120), AccountChoice),
  categories: z.record(z.string().max(220), HistoryChoice),
});

/**
 * Saves the choices, creates any new accounts, and brings in the bank lines of
 * the accounts kept. recordHistoryBatch then records them.
 */
export async function importHistory(businessId: string, form: FormData): Promise<HistoryImportState> {
  return guarded<HistoryImportState>(async () => {
    const { m, files, dateOrder } = await read(businessId, form);
    const adapter = historyAdapter();
    let choices: z.infer<typeof Choices>;
    try {
      choices = Choices.parse(JSON.parse(String(form.get("choices") ?? "")));
    } catch (e) {
      if (e instanceof z.ZodError) throw new UserError(e.issues[0]?.message ?? "Check your choices.");
      throw new UserError("Your choices didn't come through. Reload the page and try again.");
    }
    const kept = Object.entries(choices.accounts).filter(([, c]) => c !== "skip");
    if (kept.length === 0) throw new UserError("Choose at least one account to bring in.");

    const options = await categoryOptions(m.actor);
    const ids = new Set(options.map((o) => o.id));
    for (const c of Object.values(choices.categories)) {
      if (c.startsWith("cat:") && !ids.has(c.slice(4))) throw new UserError("One of the chosen categories no longer exists. Reload the page and try again.");
    }
    const accountIds = new Set(
      await ledger.tx(m.actor, async (db) =>
        (await db.query("SELECT id FROM accounts WHERE business_id = $1 AND archived_at IS NULL", [businessId])).rows.map((r) => r.id as string)),
    );
    for (const [, c] of kept) if (typeof c === "object" && "use" in c && !accountIds.has(c.use)) throw new UserError("One of the chosen accounts no longer exists. Reload the page and try again.");

    // Read the files before saving anything, so a bad file changes nothing.
    const saved = await savedConnection(m.actor);
    const before = HistorySettings.parse(saved?.settings ?? {});
    const probe: Connection = { id: saved?.id ?? randomUUID(), businessId, adapterKey: adapter.key, settings: { ...before, dateOrder }, syncCursor: null };
    await parseAll(adapter, files, probe, m.actor);

    const accountMap = { ...before.accountMap };
    for (const [key, c] of Object.entries(choices.accounts)) {
      if (c === "skip") delete accountMap[key];
      else if ("use" in c) accountMap[key] = c.use;
      else accountMap[key] = await ledger.createAccount(m.actor, c.create);
    }
    const settings = { accountMap, categoryMap: { ...before.categoryMap, ...choices.categories }, dateOrder };
    let conn: Connection;
    if (saved) {
      await ledger.tx(m.actor, (db) => db.query("UPDATE connections SET settings = $3 WHERE id = $1 AND business_id = $2", [saved.id, businessId, settings]));
      conn = { ...saved, settings };
    } else {
      conn = await ledger.createConnection(m.actor, adapter.key, adapter.displayName, settings);
    }

    const outcome = { rows: 0, added: 0, alreadyImported: 0, problems: [] as string[] };
    for (const { file, inputs } of await parseAll(adapter, files, conn, m.actor)) {
      const wanted = inputs.filter((i) => accountMap[HistoryEntry.parse(i.payload).account.key]);
      // A few thousand lines per transaction keeps each one short.
      for (let i = 0; i < wanted.length; i += 2000) {
        const r = await ledger.ingest(m.actor, adapter, conn, wanted.slice(i, i + 2000));
        outcome.added += r.inserted + r.retried - r.failed.length;
        outcome.alreadyImported += r.duplicates;
        outcome.problems.push(...r.failed.slice(0, 20).map((f) => `${file.name}: ${f.error}`));
      }
      outcome.rows += wanted.length;
    }
    revalidatePath(`/b/${businessId}`, "layout");
    return { outcome };
  });
}

export interface RecordState {
  error?: string;
  progress?: RecordProgress;
}

/** Records the next batch of imported lines from the saved choices. The screen calls it until `next` is null. */
export async function recordHistoryBatch(businessId: string, after: string | null): Promise<RecordState> {
  return guarded<RecordState>(async () => {
    const m = await requireMembership(businessId);
    if (!can(m.role, "importCsv")) throw new UserError(whyNot(m, "Your role can't import files."));
    if (after !== null && !/^[0-9a-f-]{36}$/.test(after)) throw new UserError("Reload the page and try again.");
    const conn = await savedConnection(m.actor);
    if (!conn?.id) throw new UserError("Bring in a file first.");
    const deps = { ledger, entry: { adapter: manualAdapter, connection: manualConnection(businessId) } };
    const progress = await ledger.tx(m.actor, (db) => recordHistory(db, deps, m.actor, { id: conn.id!, settings: conn.settings }, after));
    if (!progress.next) revalidatePath(`/b/${businessId}`, "layout");
    return { progress };
  });
}
