"use server";
import { revalidatePath } from "next/cache";
import { gunzipSync, strFromU8, unzipSync } from "fflate";
import Papa from "papaparse";
import { z } from "zod";
import { readXlsx } from "@/lib/xlsx";
import { getAdapter } from "@/adapters/registry";
import { AdapterInputError, type Adapter, type Connection, type UploadedFile } from "@/core/adapter";
import { autoLinkSales } from "@/core/items";
import { importFiles, previewFiles, previewMarketplace, type DepositPreview, type ImportOutcome, type MarketplacePreview } from "@/core/import";
import { type Actor } from "@/core/ledger";
import { can } from "@/core/roles";
import { ledger } from "@/lib/db";
import { requireMembership, whyNot } from "@/lib/session";

const MAX_FILE_BYTES = 5 * 1024 * 1024;
const MAX_TOTAL_BYTES = 11 * 1024 * 1024; // the server takes 12 MB a request
const MAX_UNPACKED_BYTES = 40 * 1024 * 1024;

export interface StoreMonthState {
  error?: string;
  preview?: DepositPreview[];
  summary?: MarketplacePreview;
  outcome?: ImportOutcome;
}

class UserError extends Error {}

const Answers = z.object({
  commissionBps: z.coerce.number().int().min(0).max(5000),
  depositOn: z.iso.date("Enter the date the deposit reached your bank."),
});

/** Opens .gz and .zip downloads; reports come from the store compressed. */
function unpack(name: string, bytes: Uint8Array): UploadedFile[] {
  let total = 0;
  const text = (n: string, b: Uint8Array) => {
    total += b.length;
    if (total > MAX_UNPACKED_BYTES) throw new UserError("These files are too large once unpacked. Bring in one month at a time.");
    return { name: n.slice(0, 120), text: strFromU8(b) };
  };
  try {
    if (/\.zip$/i.test(name)) {
      const entries = unzipSync(bytes, { filter: (f) => /\.(txt|csv|tsv)$/i.test(f.name) && !f.name.startsWith("__MACOSX") });
      return Object.entries(entries).map(([n, b]) => text(n.split("/").pop()!, b));
    }
    if (/\.gz$/i.test(name)) return [text(name.replace(/\.gz$/i, ""), gunzipSync(bytes))];
    // A spreadsheet download: its first sheet, read as a CSV.
    if (/\.xlsx$/i.test(name)) return [{ name: name.replace(/\.xlsx$/i, ".csv").slice(0, 120), text: Papa.unparse(readXlsx(bytes)) }];
  } catch (e) {
    if (e instanceof UserError) throw e;
    throw new UserError(`${name} couldn't be opened. Download it again, or unpack it and add the files inside.`);
  }
  return [text(name, bytes)];
}

async function read(businessId: string, form: FormData) {
  const m = await requireMembership(businessId);
  if (!can(m.role, "importCsv")) throw new UserError(whyNot(m, "Your role can't import files."));
  let adapter: Adapter;
  try {
    adapter = getAdapter(String(form.get("adapterKey") ?? ""));
  } catch {
    throw new UserError("Choose the store these reports are from.");
  }
  if (!adapter.storeReports || !adapter.parseFiles) throw new UserError("Choose the store these reports are from.");
  const files: UploadedFile[] = [];
  let total = 0;
  for (const f of form.getAll("files")) {
    if (!(f instanceof File) || f.size === 0) continue;
    if (f.size > MAX_FILE_BYTES) throw new UserError(`${f.name} is over 5 MB.`);
    total += f.size;
    files.push(...unpack(f.name, new Uint8Array(await f.arrayBuffer())));
  }
  const waiting = String(form.get("waiting") ?? "");
  if (waiting) {
    if (!/^[0-9a-f-]{36}$/.test(waiting)) throw new UserError("Choose the month again.");
    if (files.length === 0) throw new UserError("Add the month's payments file.");
    files.unshift(...(await waitingFiles(m.actor, adapter.key, waiting)));
  }
  if (files.length === 0) throw new UserError("Choose the month's report files first.");
  if (total > MAX_TOTAL_BYTES) throw new UserError("Upload up to 11 MB at a time.");
  const asks = adapter.storeReports.asks ?? ["commission", "depositDate"];
  if (asks.length === 0) return { m, adapter, files, answers: {} as Partial<z.infer<typeof Answers>> };
  const answers = Answers.safeParse({ commissionBps: form.get("commissionBps"), depositOn: form.get("depositOn") });
  if (!answers.success) throw new UserError(answers.error.issues[0]?.message ?? "Choose the commission rate and the deposit date.");
  return { m, adapter, files, answers: answers.data as Partial<z.infer<typeof Answers>> };
}

const StoredFiles = z.object({ files: z.array(z.object({ name: z.string(), text: z.string() })).min(1) });

/** The files the automatic feed kept for a month that's waiting for its payments file. */
async function waitingFiles(actor: Actor, source: string, rawEventId: string): Promise<UploadedFile[]> {
  const row = await ledger.tx(actor, async (db) =>
    (await db.query("SELECT payload FROM raw_events WHERE id = $1 AND business_id = $2 AND source = $3 AND payload ? 'waitingFor'", [
      rawEventId, actor.businessId, source,
    ])).rows[0],
  );
  const stored = StoredFiles.safeParse(row?.payload);
  if (!stored.success) throw new UserError("That month isn't waiting any more. Reload the page.");
  return stored.data.files;
}

/** The business's connection for this store, made on first use. Keeps the commission rate for next time. */
async function storeConnection(actor: Actor, adapter: Adapter, commissionBps: number | undefined): Promise<Connection> {
  const row = await ledger.tx(actor, async (db) => {
    const found = (await db.query(
      "SELECT id, settings, sync_cursor FROM connections WHERE business_id = $1 AND adapter_key = $2 AND status = 'active' ORDER BY created_at LIMIT 1",
      [actor.businessId, adapter.key],
    )).rows[0];
    if (found && commissionBps !== undefined && found.settings?.commissionBps !== commissionBps)
      await db.query("UPDATE connections SET settings = settings || $3::jsonb WHERE id = $1 AND business_id = $2", [found.id, actor.businessId, { commissionBps }]);
    return found;
  });
  const extra = commissionBps === undefined ? {} : { commissionBps };
  if (!row) return ledger.createConnection(actor, adapter.key, adapter.displayName, extra);
  return { id: row.id, businessId: actor.businessId, adapterKey: adapter.key, settings: { ...row.settings, ...extra }, syncCursor: row.sync_cursor };
}

async function guarded(fn: () => Promise<StoreMonthState>): Promise<StoreMonthState> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof UserError || e instanceof AdapterInputError) return { error: e.message };
    if (e instanceof z.ZodError) return { error: "Something in these files couldn't be read. Check they're the month's financial reports and payments file." };
    throw e;
  }
}

/** Reads one month's files and shows what would be recorded. Saves nothing. */
export async function previewStoreMonth(businessId: string, form: FormData): Promise<StoreMonthState> {
  return guarded(async () => {
    const { m, adapter, files, answers } = await read(businessId, form);
    const business = await ledger.tx(m.actor, (db) => ledger.businessContext(db, m.actor));
    const conn: Connection = { id: null, businessId, adapterKey: adapter.key, settings: answers, syncCursor: null };
    if (adapter.storeReports?.kind === "marketplace") return { preview: [], summary: await previewMarketplace(adapter, files, conn, business) };
    return { preview: await previewFiles(adapter, files, conn, business) };
  });
}

/** Records one month. Bringing the same month in again adds nothing. */
export async function importStoreMonth(businessId: string, form: FormData): Promise<StoreMonthState> {
  return guarded(async () => {
    const { m, adapter, files, answers } = await read(businessId, form);
    const saved = await storeConnection(m.actor, adapter, answers.commissionBps);
    const outcome = await importFiles(ledger, m.actor, adapter, files, { ...saved, settings: { ...saved.settings, ...answers } });
    // Marketplace sales whose listing code matches an item on hand take that item.
    if (adapter.storeReports?.kind === "marketplace" && can(m.role, "recordExpense"))
      outcome.itemsLinked = await ledger.tx(m.actor, (db) => autoLinkSales(db, businessId));
    revalidatePath(`/b/${businessId}`, "layout");
    return { outcome };
  });
}
