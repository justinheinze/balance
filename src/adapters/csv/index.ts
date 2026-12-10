// Generic CSV import with a column mapper: payments, payouts and bank or card
// transactions from any export. Each CSV connection holds one saved mapping
// (see mapping.ts); each row of an uploaded file becomes one raw event.
//
// External ids: the mapped id column when there is one. Otherwise a hash of
// the row's cells plus how many identical rows came before it in the file,
// so two identical $84 charges on the same day stay two records, and an
// overlapping later export only adds the rows that are new.

import { createHash } from "node:crypto";
import Papa from "papaparse";
import { DateTime } from "luxon";
import { z } from "zod";
import type { Adapter, BusinessContext, Connection, RawEvent, RawEventInput, UploadedFile } from "@/core/adapter";
import { AdapterInputError } from "@/core/adapter";
import type { CanonicalRecord, LineKind, PaymentDraft } from "@/core/canonical";
import { maskDigits } from "@/core/mask";
import { parseAmount } from "@/core/money";
import { CsvMapping, mappedColumns, structuredColumns, type ParsedMapping } from "./mapping";

type Row = Record<string, string>;
const MAX_ROWS = 20000;

const RowPayload = z.object({ row: z.record(z.string(), z.string()) });

export function sourceFor(connection: Connection): string {
  if (!connection.id) throw new AdapterInputError("CSV imports need a saved connection with a column mapping");
  return `csv:${connection.id}`;
}

function mappingOf(connection: Connection): ParsedMapping {
  const parsed = CsvMapping.safeParse(connection.settings);
  if (!parsed.success) throw new AdapterInputError("This connection's column mapping is invalid", z.treeifyError(parsed.error));
  return parsed.data;
}

function rowHash(row: Row): string {
  const canonical = JSON.stringify(Object.keys(row).sort().map((k) => [k, row[k]!.trim()]));
  return createHash("sha256").update(canonical).digest("hex").slice(0, 32);
}

const LUXON_FORMATS: Record<ParsedMapping["dateFormat"], string> = {
  "YYYY-MM-DD": "yyyy-MM-dd",
  "MM/DD/YYYY": "MM/dd/yyyy",
  "DD/MM/YYYY": "dd/MM/yyyy",
  "M/D/YYYY": "M/d/yyyy",
  "D/M/YYYY": "d/M/yyyy",
};

function cell(row: Row, column: string | undefined): string {
  return column ? (row[column] ?? "").trim() : "";
}

function parseDate(value: string, m: ParsedMapping, zone: string): DateTime {
  const d = DateTime.fromFormat(value, LUXON_FORMATS[m.dateFormat], { zone });
  if (!d.isValid) throw new AdapterInputError(`Date "${value}" does not match ${m.dateFormat}`);
  return d;
}

function amountOrZero(value: string, ctx: BusinessContext, m: ParsedMapping): number {
  return value === "" ? 0 : parseAmount(value, ctx.currency, { decimalSeparator: m.decimalSeparator });
}

function normalizePaymentRow(row: Row, externalId: string, m: Extract<ParsedMapping, { target: "payments" }>, ctx: BusinessContext): CanonicalRecord[] {
  const c = m.columns;
  let when = parseDate(cell(row, c.date), m, ctx.timeZone);
  const time = cell(row, c.time);
  if (time) {
    const t = DateTime.fromFormat(time, time.length > 5 ? "H:mm:ss" : "H:mm", { zone: ctx.timeZone });
    if (!t.isValid) throw new AdapterInputError(`Time "${time}" is not HH:MM`);
    when = when.set({ hour: t.hour, minute: t.minute, second: t.second });
  }

  const lines: PaymentDraft["lines"] = [];
  for (const [kind, column] of Object.entries(c.lines) as [LineKind, string][]) {
    let amount = amountOrZero(cell(row, column), ctx, m);
    if (amount === 0) continue;
    if (kind === "discount") amount = -Math.abs(amount);
    lines.push({ key: kind, kind, amountMinor: amount, quantity: 1 });
  }
  if (lines.length === 0) throw new AdapterInputError("Row has no amounts in the mapped columns");
  const grossMinor = lines.reduce((s, l) => s + l.amountMinor, 0);
  if (c.gross) {
    const reported = amountOrZero(cell(row, c.gross), ctx, m);
    if (reported !== grossMinor) {
      throw new AdapterInputError(`Row lines total ${grossMinor} but the total column says ${reported}`);
    }
  }

  const tenderLabel = cell(row, c.tender);
  const tender = (tenderLabel && m.tenderValues[tenderLabel]) || m.defaultTender;
  const lastFour = cell(row, c.cardLastFour);
  const payoutRef = cell(row, c.payoutId) || undefined;
  const occurredAt = when.toUTC().toISO()!;

  const records: CanonicalRecord[] = [];
  const clientName = cell(row, c.client);
  const partyRef = clientName ? `client:${clientName.toLowerCase()}` : undefined;
  if (partyRef) {
    records.push({ type: "party", externalId: partyRef, partyType: "client", displayName: clientName, is1099Contractor: false });
  }
  records.push({
    type: "payment",
    externalId,
    occurredAt,
    partyRef,
    status: "completed",
    grossMinor,
    lines,
    tenders: [
      {
        key: "1",
        tender,
        amountMinor: grossMinor,
        ...(tender === "card" && /^\d{4}$/.test(lastFour) ? { cardLastFour: lastFour } : {}),
      },
    ],
    payoutRef,
  });
  const fee = amountOrZero(cell(row, c.fee), ctx, m);
  if (fee !== 0) {
    records.push({ type: "fee", externalId: `${externalId}:fee`, occurredAt, paymentRef: externalId, payoutRef, amountMinor: Math.abs(fee) });
  }
  return records;
}

function normalizeRow(row: Row, externalId: string, m: ParsedMapping, ctx: BusinessContext): CanonicalRecord[] {
  switch (m.target) {
    case "payments":
      return normalizePaymentRow(row, externalId, m, ctx);
    case "payouts": {
      const c = m.columns;
      const gross = amountOrZero(cell(row, c.gross), ctx, m);
      const fees = Math.abs(amountOrZero(cell(row, c.fees), ctx, m));
      const refunds = Math.abs(amountOrZero(cell(row, c.refunds), ctx, m));
      const net = amountOrZero(cell(row, c.net), ctx, m);
      if (net !== gross - fees - refunds) {
        throw new AdapterInputError(`Deposit net ${net} is not gross ${gross} minus fees ${fees} minus refunds ${refunds}`);
      }
      return [
        {
          type: "payout",
          externalId,
          arrivalOn: parseDate(cell(row, c.date), m, ctx.timeZone).toISODate()!,
          status: "paid",
          grossMinor: gross,
          feesMinor: fees,
          refundsMinor: refunds,
          netMinor: net,
          destinationAccountId: m.destinationAccountId,
        },
      ];
    }
    case "bank_transactions": {
      const c = m.columns;
      let amount: number;
      if ("amount" in c) {
        amount = amountOrZero(cell(row, c.amount), ctx, m);
        if (m.amountSign === "positive_is_money_out") amount = -amount;
      } else {
        amount = Math.abs(amountOrZero(cell(row, c.credit), ctx, m)) - Math.abs(amountOrZero(cell(row, c.debit), ctx, m));
      }
      if (amount === 0) return []; // zero-amount rows (e.g. balance notes) carry nothing to record
      return [
        {
          type: "bank_transaction",
          externalId,
          accountId: m.accountId,
          postedOn: parseDate(cell(row, c.date), m, ctx.timeZone).toISODate()!,
          amountMinor: amount,
          description: cell(row, c.description) || "(no description)",
        },
      ];
    }
  }
}

export const csvAdapter: Adapter = {
  key: "csv",
  displayName: "CSV import",
  docsPage: "bank-files",
  capabilities: ["payments", "payouts", "fees", "bank_transactions"],

  async connect() {
    return {}; // the mapping is saved when the user maps the first file
  },
  async sync() {
    return { events: [], nextCursor: null }; // files are uploaded, never pulled
  },

  async parseFile(file: UploadedFile, connection: Connection, _business: BusinessContext): Promise<RawEventInput[]> {
    const m = mappingOf(connection);
    const source = sourceFor(connection);
    const parsed = Papa.parse<Row>(file.text.replace(/^﻿/, ""), { header: true, skipEmptyLines: "greedy" });
    if (parsed.errors.length) {
      const e = parsed.errors[0]!;
      throw new AdapterInputError(`Could not read ${file.name}: ${e.message}${e.row !== undefined ? ` (row ${e.row + 2})` : ""}`);
    }
    const headers = parsed.meta.fields ?? [];
    const missing = mappedColumns(m).filter((col) => !headers.includes(col));
    if (missing.length) throw new AdapterInputError(`${file.name} is missing mapped column(s): ${missing.join(", ")}`);
    if (parsed.data.length > MAX_ROWS) throw new AdapterInputError(`${file.name} has more than ${MAX_ROWS} rows; split it`);

    const keep = structuredColumns(m);
    const seen = new Map<string, number>();
    return parsed.data.map((raw) => {
      // Mask every free-text cell (including unmapped ones) before storing.
      const row: Row = Object.fromEntries(
        headers.map((h) => [h, keep.has(h) ? (raw[h] ?? "").trim() : maskDigits((raw[h] ?? "").trim())]),
      );
      const idCol = (m.columns as { id?: string }).id;
      let externalId = idCol ? row[idCol] : "";
      if (!externalId) {
        const h = rowHash(row);
        const n = (seen.get(h) ?? 0) + 1;
        seen.set(h, n);
        externalId = `row:${h}:${n}`;
      }
      return { source, externalId, payload: { row } };
    });
  },

  normalize(raw: RawEvent, ctx): CanonicalRecord[] {
    const { row } = RowPayload.parse(raw.payload);
    return normalizeRow(row, raw.externalId, mappingOf(ctx.connection), ctx);
  },

  async disconnect() {},
};
