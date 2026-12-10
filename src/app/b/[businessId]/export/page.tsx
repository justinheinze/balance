import { notFound } from "next/navigation";
import { DateTime } from "luxon";
import { Download, Lock, RotateCw } from "lucide-react";
import { EXPORTS, type ExportName } from "@/core/export";
import { lockedThrough, lockLabel } from "@/core/books-lock";
import { currentPeriod, lastDay, periodContext, yearPeriod } from "@/core/reports/period";
import { can } from "@/core/roles";
import { listPackages } from "@/core/yearend/build";
import { ledger } from "@/lib/db";
import { requireMembership, keptRead, keptCall } from "@/lib/session";
import { PageHeader } from "@/components/ui";
import { buildYearEnd, lockBooks, retryYearEnd, shareYearEnd, unlockBooks, unshareYearEnd } from "./actions";
import { AutoRefresh } from "./_yearend/AutoRefresh";
import { ShareLink } from "./_yearend/ShareLink";

// Building runs after the response, within this page's time limit.
export const maxDuration = 300;

function size(bytes: number | null) {
  if (bytes === null) return "";
  return bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export default async function Export({ params, searchParams }: { params: Promise<{ businessId: string }>; searchParams: Promise<{ lock?: string; lockError?: string }> }) {
  const { businessId } = await params;
  const q = await searchParams;
  const m = await requireMembership(businessId);
  if (!can(m.role, "exportData")) notFound();
  const { ctx, locked } = await keptRead(m, "/export#1", [await params, await searchParams], async (db) => ({ ctx: await periodContext(db, businessId), locked: await lockedThrough(db, businessId) }));
  const today = DateTime.now().setZone(ctx.timeZone);
  const packages = await keptCall(m, "listPackages", [], () => listPackages(ledger, m.actor));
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

      <section className="card" id="lock">
        <h2>Lock a finished year</h2>
        <p className="hint">
          Once a year has gone to your preparer, lock it so the numbers they filed can&apos;t drift. Nothing dated on or before the lock
          date can be added or changed, by anyone or by an import, until an owner unlocks it. Receipts can still be attached.
        </p>
        {q.lockError && <p className="error" role="alert">{q.lockError}</p>}
        {q.lock === "on" && locked && <p className="notice ok" role="status">Locked through {lockLabel(locked)}.</p>}
        {q.lock === "off" && !locked && <p className="notice ok" role="status">Unlocked. Every date can be changed again.</p>}
        {locked ? (
          <>
            <p><span className="badge ok"><Lock size={14} aria-hidden />Locked through {lockLabel(locked)}</span></p>
            {m.role === "owner" && (
              <form action={unlockBooks.bind(null, businessId)} className="inline">
                <button type="submit" className="small">Unlock</button>
              </form>
            )}
          </>
        ) : m.role === "owner" ? (
          <form action={lockBooks.bind(null, businessId)} className="filter-row">
            <label htmlFor="through">Lock through</label>
            <input id="through" name="through" type="date" required defaultValue={lastDay(yearPeriod(thisYear - 1, ctx))} max={today.minus({ days: 1 }).toISODate()!} />
            <button type="submit">Lock</button>
          </form>
        ) : (
          <p className="hint">Nothing is locked. Only an owner can lock the books.</p>
        )}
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
