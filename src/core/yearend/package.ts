// What goes in the year-end package, in order:
//
//   README.txt
//   reports/   every report for the year, as a PDF and a CSV
//   Questions for the preparer.pdf / .csv
//   data/      every raw CSV export (all dates)
//   receipts/  the year's receipts, in a folder per month
//
// Everything is read as the member who asked for the package, so row-level
// security decides what goes in, exactly as on screen.

import type pg from "pg";
import { EXPORTS, exportCsv, type ExportName } from "../export";
import { decimal, tableCsv } from "./table";
import { tablePdf } from "./pdf";
import { packageReports, questionsTable, type PackageOptions } from "./reports";
import { lastDay, yearPeriod, periodContext } from "../reports/period";
import type { ZipEntry } from "./zip";

export interface ReceiptRef {
  path: string;
  blobPathname: string;
}

export interface PackagePlan {
  businessName: string;
  periodLabel: string;
  /** Reports, questions, exports and the readme, ready to write. */
  files: ZipEntry[];
  /** Receipt files to fetch from storage, with where each goes in the zip. */
  receipts: ReceiptRef[];
}

const enc = new TextEncoder();

/** Characters a file name can safely hold on Windows, macOS and Linux. */
export function safeName(s: string, max = 60): string {
  return s.replace(/[\\/:*?"<>|\u0000-\u001F]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max).trim() || "untitled";
}

/** Must run inside a transaction with the user's RLS context set. */
export async function planPackage(
  db: pg.ClientBase,
  businessId: string,
  year: number,
  opts: PackageOptions,
  generatedAt: Date,
): Promise<PackagePlan> {
  const ctx = await periodContext(db, businessId);
  const business = (await db.query("SELECT name FROM businesses WHERE id = $1", [businessId])).rows[0].name as string;
  const period = yearPeriod(year, ctx);
  const generated = generatedAt.toISOString();
  const meta = { business, currency: ctx.currency, generated };
  const files: ZipEntry[] = [];

  const reports = await packageReports(db, businessId, year, period, opts);
  for (const t of reports) {
    files.push({ path: `reports/${t.file}.pdf`, data: await tablePdf(t, meta) });
    files.push({ path: `reports/${t.file}.csv`, data: enc.encode(tableCsv(t, ctx.currency)) });
  }
  const q = await questionsTable(db, businessId);
  files.push({ path: `${q.file}.pdf`, data: await tablePdf(q, meta) });
  files.push({ path: `${q.file}.csv`, data: enc.encode(tableCsv(q, ctx.currency)) });
  for (const name of Object.keys(EXPORTS) as ExportName[]) {
    files.push({ path: `data/${name}.csv`, data: enc.encode("﻿" + (await exportCsv(db, businessId, name))) });
  }

  // Receipts for the year's expenses, by expense date.
  const { rows } = await db.query(
    `SELECT r.id, r.blob_pathname, r.content_type, to_char(e.incurred_on, 'YYYY-MM-DD') AS date,
            coalesce(pa.display_name, e.memo, 'No vendor') AS vendor, e.amount_minor::bigint AS amount
       FROM receipts r JOIN expenses e ON e.id = r.expense_id
       LEFT JOIN parties pa ON pa.id = e.vendor_party_id
      WHERE r.business_id = $1 AND r.voided_at IS NULL AND e.voided_at IS NULL
        AND e.incurred_on >= $2::date AND e.incurred_on < $3::date
      ORDER BY e.incurred_on, r.uploaded_at`,
    [businessId, period.from, period.to],
  );
  const ext = (pathname: string) => pathname.match(/\.([a-z0-9]{2,5})$/i)?.[1]?.toLowerCase() ?? "bin";
  const receipts: ReceiptRef[] = rows.map((r) => ({
    path: `receipts/${r.date.slice(0, 7)}/${r.date} ${safeName(r.vendor, 40)} ${decimal(Number(r.amount), ctx.currency)} ${String(r.id).slice(0, 8)}.${ext(r.blob_pathname)}`,
    blobPathname: r.blob_pathname,
  }));

  const readme = [
    `${business}: year-end package for ${period.label}`,
    `Covers ${period.from} to ${lastDay(period)}. Built ${generated.slice(0, 16).replace("T", " ")} UTC.`,
    "",
    "reports/   Each report as a PDF to read and a CSV to work with:",
    ...reports.map((t) => `           ${t.file}`),
    `${q.file}.pdf / .csv`,
    "           Settings the owner chose or left for the preparer, and which are confirmed.",
    "data/      Every record in the books, all dates, as CSV. Voided records are included and marked.",
    ...(Object.entries(EXPORTS) as [string, string][]).map(([k, v]) => `           ${k}.csv: ${v}`),
    `receipts/  ${receipts.length} receipt file${receipts.length === 1 ? "" : "s"} for the year's expenses, in a folder per month,`,
    "           named by date, vendor, amount and a short id.",
    "",
    "Amounts in the CSV files are plain decimals in the business's currency (" + ctx.currency + ").",
    "two pans records and organizes the numbers; it doesn't give tax advice. Anything marked",
    "placeholder or unconfirmed is for the preparer to decide.",
    "",
  ].join("\r\n");
  files.unshift({ path: "README.txt", data: enc.encode(readme) });

  return { businessName: business, periodLabel: period.label, files, receipts };
}
