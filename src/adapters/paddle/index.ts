// Reseller adapter (Paddle Billing): the payout reconciliation report.
//
// Paddle is the seller of record: it charges the customer, adds and pays the
// sales tax or VAT, takes its fee and pays out once a month. Its payout
// reconciliation report (Reports in the Paddle dashboard, CSV) has one row
// per balance movement: a sale, a refund, a chargeback, a rebate or a wire
// fee, each with the gross, the tax, every fee and what it added to the
// payout, all in the balance currency. The rows of one payout share a
// remittance reference and add up to the payout to the cent.
//
// parseFiles() keeps only what the books need from each row (never the
// customer's email, ZIP or tax code) and makes one raw event per payout,
// plus one per row not paid out yet. Bringing the same report in twice adds
// nothing, and a row brought in before its payout is linked to it later.

import Papa from "papaparse";
import { z } from "zod";
import type { Adapter, BusinessContext, Connection, RawEvent, RawEventInput, UploadedFile } from "@/core/adapter";
import { AdapterInputError } from "@/core/adapter";
import { parseAmount } from "@/core/money";
import { normalizeGroup, Group, type Row } from "./normalize";

const SOURCE = "paddle";
const MAX_ROWS = 50_000;
const REQUIRED = [
  "remittance_reference", "transaction_id", "adjustment_id", "balance_movement_type", "direction", "balance_movement_date",
  "balance_currency_code", "total_gross_in_balance_currency", "tax_in_balance_currency", "balance_movement_in_balance_currency",
] as const;

const cell = (r: Record<string, string>, k: string) => (r[k] ?? "").trim();

function readReport(file: UploadedFile, currency: string): Row[] {
  const parsed = Papa.parse<Record<string, string>>(file.text.replace(/^﻿/, ""), {
    header: true, skipEmptyLines: true, transformHeader: (h) => h.trim().toLowerCase(),
  });
  const fields = parsed.meta.fields ?? [];
  const missing = REQUIRED.filter((c) => !fields.includes(c));
  if (missing.length) throw new AdapterInputError(`${file.name} isn't a payout reconciliation report: it has no ${missing[0]} column.`);
  if (parsed.data.length > MAX_ROWS) throw new AdapterInputError(`${file.name} has more than ${MAX_ROWS} rows.`);
  return parsed.data.map((r, i) => {
    const bal = cell(r, "balance_currency_code").toUpperCase();
    if (bal !== currency) throw new AdapterInputError(`${file.name}: Paddle keeps this balance in ${bal}, but the books are kept in ${currency}.`);
    const amount = (k: string) => {
      const v = cell(r, k);
      if (v === "") return 0;
      try {
        return parseAmount(v, bal);
      } catch {
        throw new AdapterInputError(`${file.name}, row ${i + 2}: ${k} "${v}" isn't an amount`);
      }
    };
    const movedAt = new Date(cell(r, "balance_movement_date"));
    if (Number.isNaN(movedAt.getTime())) throw new AdapterInputError(`${file.name}, row ${i + 2}: no balance movement date`);
    const payoutAt = cell(r, "payout_created_at");
    const direction = cell(r, "direction");
    if (direction !== "in" && direction !== "out") throw new AdapterInputError(`${file.name}, row ${i + 2}: direction "${direction}" isn't in or out`);
    return {
      type: cell(r, "balance_movement_type").toLowerCase().slice(0, 40),
      direction,
      reference: cell(r, "remittance_reference").slice(0, 120) || null,
      payoutCreatedOn: payoutAt && !Number.isNaN(new Date(payoutAt).getTime()) ? new Date(payoutAt).toISOString().slice(0, 10) : null,
      transactionId: cell(r, "transaction_id").slice(0, 120) || null,
      adjustmentId: cell(r, "adjustment_id").slice(0, 120) || null,
      subscription: cell(r, "subscription_id") !== "",
      products: cell(r, "product_name_list").slice(0, 200),
      productIds: cell(r, "product_id_list").slice(0, 200),
      paymentMethod: cell(r, "payment_method").toLowerCase().slice(0, 40),
      movedAt: movedAt.toISOString(),
      gross: amount("total_gross_in_balance_currency"),
      tax: amount("tax_in_balance_currency"),
      net: amount("balance_movement_in_balance_currency"),
      line: i + 2,
    } satisfies Row;
  });
}

export const paddleAdapter: Adapter = {
  key: SOURCE,
  displayName: "Paddle",
  capabilities: ["payments", "refunds", "fees", "payouts"],
  storeReports: {
    kind: "reseller",
    asks: [],
    description: "Import Paddle's payout reconciliation report: each sale, the tax Paddle paid, its fees and every payout.",
    howToDownload:
      "In Paddle, open Reports and create a Payout reconciliation report, filtered by the payout's remittance reference or by a date range. " +
      "Download the CSV when it's ready and bring it in. A report can hold several payouts.",
    fileTypes: [".csv", ".zip"],
  },

  async connect() {
    throw new AdapterInputError("Paddle isn't connected. Import its payout reconciliation report instead.");
  },
  async sync(_connection: Connection, cursor: unknown) {
    return { events: [], nextCursor: cursor };
  },
  async disconnect() {},

  async parseFiles(files: UploadedFile[], _connection: Connection, business: BusinessContext): Promise<RawEventInput[]> {
    const rows = files.flatMap((f) => readReport(f, business.currency));
    if (rows.length === 0) throw new AdapterInputError("The report has no rows. Check its filter covers a payout.");
    const groups = new Map<string, Row[]>();
    for (const r of rows) {
      const id = r.reference ? `payout:${r.reference}` : `movement:${r.adjustmentId ?? r.transactionId ?? `${r.type}:${r.movedAt}`}`;
      groups.set(id, [...(groups.get(id) ?? []), r]);
    }
    return [...groups].map(([externalId, rs]) => {
      const payload: Group = { version: 1, reference: rs[0]!.reference, rows: rs.map(({ line: _line, ...r }) => r) };
      return { source: SOURCE, externalId, payload };
    });
  },

  normalize(raw: RawEvent) {
    const g = Group.safeParse(raw.payload);
    if (!g.success) throw new AdapterInputError("This Paddle report couldn't be read", z.treeifyError(g.error));
    return normalizeGroup(g.data);
  },
};
