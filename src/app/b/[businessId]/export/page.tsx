import { notFound } from "next/navigation";
import { DateTime } from "luxon";
import { Download, RotateCw } from "lucide-react";
import { EXPORTS, type ExportName } from "@/core/export";
import { currentPeriod, periodContext, yearPeriod } from "@/core/reports/period";
import { can } from "@/core/roles";
import { listPackages } from "@/core/yearend/build";
import { ledger } from "@/lib/db";
import { requireMembership } from "@/lib/session";
import { PageHeader } from "@/components/ui";
import { buildYearEnd, retryYearEnd, shareYearEnd, unshareYearEnd } from "./actions";
import { AutoRefresh } from "./_yearend/AutoRefresh";
import { ShareLink } from "./_yearend/ShareLink";

// Building runs after the response, within this page's time limit.
export const maxDuration = 300;

function size(bytes: number | null) {
  if (bytes === null) return "";
  return bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export default async function Export({ params }: { params: Promise<{ businessId: string }> }) {
  const { businessId } = await params;
  const m = await requireMembership(businessId);
  if (!can(m.role, "exportData")) notFound();
  const ctx = await ledger.tx(m.actor, (db) => periodContext(db, businessId));
  const packages = await listPackages(ledger, m.actor);
  const thisYear = Number(currentPeriod("year", ctx).short.replace(/^FY/, ""));
  const years = [thisYear - 1, thisYear, thisYear - 2];
  const when = (d: Date) => DateTime.fromJSDate(d).setZone(ctx.timeZone).toFormat("LLL d, yyyy, h:mm a");
  const busy = packages.some((p) => p.status === "queued" || p.status === "building");

  return (
    <>
      <PageHeader
        title="Export your data"
        description={`Everything in ${m.name}: one package for your tax preparer, or each kind of record as a CSV file.`}
      />
      <section className="card" id="year-end">
        <h2>Year-end package</h2>
        <p className="hint">
          One zip for your preparer: every report for the year as a PDF and a spreadsheet, the questions for your preparer with your answers,
          every record as CSV, and the year&apos;s receipts in a folder per month. It builds in the background; you can leave this page.
        </p>
        <form action={buildYearEnd.bind(null, businessId)} className="filter-row">
          <label htmlFor="year">Year</label>
          <select id="year" name="year" defaultValue={thisYear - 1}>
            {years.sort((a, b) => b - a).map((y) => <option key={y} value={y}>{yearPeriod(y, ctx).label}</option>)}
          </select>
          <button type="submit" className="primary">Build package</button>
        </form>
        {busy && <AutoRefresh />}
        {packages.length === 0 ? (
          <p className="empty">No packages yet.</p>
        ) : (
          <ul className="package-builds">
            {packages.map((p) => (
              <li key={p.id}>
                <div>
                  <strong>{yearPeriod(p.year, ctx).label}</strong>
                  {p.status === "ready" && <span className="badge ok">Ready</span>}
                  {(p.status === "queued" || p.status === "building") && <span className="badge" role="status">Building…</span>}
                  {p.status === "failed" && <span className="badge warn">Didn&apos;t finish</span>}
                  {p.shareExpiresAt && <span className="badge">Shared until {DateTime.fromJSDate(p.shareExpiresAt).setZone(ctx.timeZone).toFormat("LLL d")}</span>}
                  <span className="hint block">
                    {p.status === "ready" && p.finishedAt
                      ? `Built ${when(p.finishedAt)} · ${size(p.byteSize)} · ${p.fileCount} files, ${p.receiptCount} receipt${p.receiptCount === 1 ? "" : "s"}`
                      : p.status === "failed" ? `${p.error ?? "Something went wrong."} Try again, or ask for help if it keeps happening.`
                      : `Asked for ${when(p.requestedAt)}. Large years with many receipts can take a few minutes.`}
                  </span>
                </div>
                <div className="package-actions">
                  {p.status === "ready" && (
                    <>
                      <a className="button small" href={`/b/${businessId}/export/package/${p.id}`} download><Download size={16} aria-hidden />Download</a>
                      <ShareLink action={shareYearEnd.bind(null, businessId, p.id)} shared={Boolean(p.shareExpiresAt)} timeZone={ctx.timeZone} />
                      {p.shareExpiresAt && (
                        <form action={unshareYearEnd.bind(null, businessId, p.id)} className="inline">
                          <button type="submit" className="link">Withdraw link</button>
                        </form>
                      )}
                    </>
                  )}
                  {p.status === "failed" && (
                    <form action={retryYearEnd.bind(null, businessId, p.id)} className="inline">
                      <button type="submit" className="small"><RotateCw size={16} aria-hidden />Try again</button>
                    </form>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
        <p className="hint">A share link works for 7 days without signing in. Building a new package for the same year replaces the old one and its link.</p>
      </section>

      <section className="card">
        <h2>Records as CSV</h2>
        <p className="hint">Each file covers all dates. Voided entries are included and marked.</p>
        <table>
          <tbody>
            {(Object.keys(EXPORTS) as ExportName[]).map((name) => (
              <tr key={name}>
                <td>{EXPORTS[name]}</td>
                <td className="num"><a className="button small" href={`/b/${businessId}/export/${name}`} download><Download size={16} aria-hidden />Download</a></td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </>
  );
}
