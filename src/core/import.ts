// Reading an uploaded file through an adapter: a dry run that writes nothing,
// and the real import. Works with any adapter that implements parseFile.

import { randomUUID } from "node:crypto";
import type { Adapter, BusinessContext, Connection, RawEvent, RawEventInput, UploadedFile } from "./adapter";
import { CanonicalRecord } from "./canonical";
import type { Actor, IngestResult, Ledger } from "./ledger";

export interface RowProblem {
  /** Line in the file, counting the header as line 1. */
  line: number;
  error: string;
}

export interface PreviewSample {
  line: number;
  date: string;
  description: string;
  amountMinor: number;
}

export interface ImportPreview {
  rows: number;
  ready: number;
  /** Rows that carry nothing to record (e.g. a zero-amount note line). */
  empty: number;
  problems: RowProblem[];
  samples: PreviewSample[];
}

export interface ImportOutcome {
  rows: number;
  added: number;
  alreadyImported: number;
  problems: RowProblem[];
}

function message(e: unknown): string {
  if (e && typeof e === "object" && "issues" in e && Array.isArray(e.issues) && e.issues[0]?.message) return String(e.issues[0].message);
  return e instanceof Error ? e.message : String(e);
}

function sample(line: number, records: CanonicalRecord[]): PreviewSample | undefined {
  for (const r of records) {
    if (r.type === "payment") {
      const party = records.find((p) => p.type === "party");
      return { line, date: r.occurredAt.slice(0, 10), description: party?.type === "party" ? party.displayName : "Walk-in", amountMinor: r.grossMinor };
    }
    if (r.type === "payout") return { line, date: r.arrivalOn, description: "Deposit", amountMinor: r.netMinor };
    if (r.type === "bank_transaction") return { line, date: r.postedOn, description: r.description, amountMinor: r.amountMinor };
    if (r.type === "expense") return { line, date: r.incurredOn, description: r.memo ?? "Expense", amountMinor: r.lines.reduce((t, l) => t + l.amountMinor, 0) };
  }
  return undefined;
}

/**
 * Reads the file and normalizes every row without storing anything. The
 * connection may be unsaved: when it has no id, a throwaway one is used.
 */
export async function previewFile(adapter: Adapter, file: UploadedFile, connection: Connection, business: BusinessContext): Promise<ImportPreview> {
  if (!adapter.parseFile) throw new Error(`${adapter.displayName} does not read files`);
  const conn = connection.id ? connection : { ...connection, id: randomUUID() };
  const inputs = await adapter.parseFile(file, conn, business);
  const out: ImportPreview = { rows: inputs.length, ready: 0, empty: 0, problems: [], samples: [] };
  inputs.forEach((input, i) => {
    const line = i + 2;
    const raw: RawEvent = { ...input, id: randomUUID(), businessId: business.businessId, connectionId: conn.id, receivedAt: new Date(0).toISOString() };
    try {
      const records = adapter.normalize(raw, { ...business, connection: conn }).map((r) => CanonicalRecord.parse(r));
      if (records.length === 0) return void out.empty++;
      out.ready++;
      const s = out.samples.length < 5 ? sample(line, records) : undefined;
      if (s) out.samples.push(s);
    } catch (e) {
      out.problems.push({ line, error: message(e) });
    }
  });
  return out;
}

/** Reads the file and records it. Rows that fail are reported; the rest are saved. */
export async function importFile(ledger: Ledger, actor: Actor, adapter: Adapter, file: UploadedFile, connection: Connection): Promise<ImportOutcome> {
  if (!adapter.parseFile) throw new Error(`${adapter.displayName} does not read files`);
  const business = await ledger.tx(actor, (db) => ledger.businessContext(db, actor));
  const inputs: RawEventInput[] = await adapter.parseFile(file, connection, business);
  const result: IngestResult = await ledger.ingest(actor, adapter, connection, inputs);
  const lineOf = new Map(inputs.map((input, i) => [input.externalId, i + 2]));
  return {
    rows: inputs.length,
    added: result.inserted + result.retried - result.failed.length,
    alreadyImported: result.duplicates,
    problems: result.failed.map((f) => ({ line: lineOf.get(f.externalId) ?? 0, error: f.error })).sort((a, b) => a.line - b.line),
  };
}

/** One deposit, as a set of files that belong together (a store month) would record it. */
export interface DepositPreview {
  /** The deposit date. */
  arrivalOn: string;
  sales: number;
  salesMinor: number;
  refundsMinor: number;
  commissionMinor: number;
  storeTaxMinor: number;
  otherFeesMinor: number;
  depositMinor: number;
  review?: string;
}

function depositsOf(adapter: Adapter, inputs: RawEventInput[], conn: Connection, business: BusinessContext): DepositPreview[] {
  return inputs.flatMap((input) => {
    const raw: RawEvent = { ...input, id: randomUUID(), businessId: business.businessId, connectionId: conn.id, receivedAt: new Date(0).toISOString() };
    const records = adapter.normalize(raw, { ...business, connection: conn }).map((r) => CanonicalRecord.parse(r));
    const fee = (kind: string) => records.reduce((t, r) => t + (r.type === "fee" && (r.kind ?? "processor") === kind ? r.amountMinor : 0), 0);
    return records.flatMap((r) => r.type !== "payout" ? [] : [{
      arrivalOn: r.arrivalOn,
      sales: records.filter((x) => x.type === "payment").length,
      salesMinor: r.grossMinor,
      refundsMinor: r.refundsMinor,
      commissionMinor: fee("store_commission"),
      storeTaxMinor: fee("store_tax"),
      otherFeesMinor: r.feesMinor - fee("store_commission") - fee("store_tax"),
      depositMinor: r.netMinor,
      review: r.review,
    }]);
  });
}

/**
 * Reads files that belong together (one store month) and reports the deposits
 * they would record, without storing anything. Throws on files that can't be read.
 */
export async function previewFiles(adapter: Adapter, files: UploadedFile[], connection: Connection, business: BusinessContext): Promise<DepositPreview[]> {
  if (!adapter.parseFiles) throw new Error(`${adapter.displayName} does not read sets of files`);
  const conn = connection.id ? connection : { ...connection, id: randomUUID() };
  return depositsOf(adapter, await adapter.parseFiles(files, conn, business), conn, business);
}

/** Records files that belong together. Nothing is added twice. */
export async function importFiles(ledger: Ledger, actor: Actor, adapter: Adapter, files: UploadedFile[], connection: Connection): Promise<ImportOutcome> {
  if (!adapter.parseFiles) throw new Error(`${adapter.displayName} does not read sets of files`);
  const business = await ledger.tx(actor, (db) => ledger.businessContext(db, actor));
  const inputs = await adapter.parseFiles(files, connection, business);
  const result = await ledger.ingest(actor, adapter, connection, inputs);
  return {
    rows: inputs.length,
    added: result.inserted + result.retried - result.failed.length,
    alreadyImported: result.duplicates,
    problems: result.failed.map((f) => ({ line: 0, error: f.error })),
  };
}
