import { IntentLink as Link } from "@/components/IntentLink";
import { DateTime } from "luxon";
import { notFound } from "next/navigation";
import { formatMoney } from "@/core/money";
import { listBankLines } from "@/core/reconcile";
import { can } from "@/core/roles";
import { ledger } from "@/lib/db";
import { requireMembership, keptRead } from "@/lib/session";
import { confirmMatch, removeMatch } from "./actions";
import { Check } from "lucide-react";
import { MonthNav, PageHeader } from "@/components/ui";

export default async function Bank({ params, searchParams }: { params: Promise<{ businessId: string }>; searchParams: Promise<{ month?: string; show?: string }> }) {
  const { businessId } = await params;
  const m = await requireMembership(businessId);
  if (!can(m.role, "viewReports")) notFound();
  const q = await searchParams;
  const { lines, currency, month } = await keptRead(m, "/bank#1", [await params, await searchParams], async (db) => {
    const b = (await db.query("SELECT currency, time_zone FROM businesses WHERE id = $1", [businessId])).rows[0];
    // Default to the latest month that has any lines, so the page isn't empty after an import.
    const latest = (await db.query("SELECT to_char(max(posted_on), 'YYYY-MM') AS m FROM bank_transactions WHERE business_id = $1 AND voided_at IS NULL", [businessId])).rows[0].m;
    const month = q.month && /^\d{4}-(0[1-9]|1[0-2])$/.test(q.month) ? q.month : latest ?? DateTime.now().setZone(b.time_zone).toFormat("yyyy-MM");
    return { lines: await listBankLines(db, businessId, month), currency: b.currency as string, month };
  });
  const unmatchedOnly = q.show === "unmatched";
  const shown = unmatchedOnly ? lines.filter((l) => !l.match) : lines;
  const unmatched = lines.filter((l) => !l.match).length;
  const d = DateTime.fromFormat(month, "yyyy-MM");
  const canMatch = can(m.role, "recordExpense");
  const base = `/b/${businessId}`;
  const href = (mo: string, show = unmatchedOnly) => `?month=${mo}${show ? "&show=unmatched" : ""}`;

  return (
    <>
      <PageHeader
        title="Bank and card lines"
        description="Lines from imported statements. Matching a line to its deposit or expense shows what has been accounted for. Suggestions are the same amount within a few days; nothing is matched until you confirm it."
      />
      <MonthNav
        prevHref={href(d.minus({ months: 1 }).toFormat("yyyy-MM"))} prevLabel={d.minus({ months: 1 }).toFormat("LLLL")}
        current={d.toFormat("LLLL yyyy")}
        nextHref={href(d.plus({ months: 1 }).toFormat("yyyy-MM"))} nextLabel={d.plus({ months: 1 }).toFormat("LLLL")}
      />
      <p className="hint">
        {unmatched === 0 ? (lines.length > 0 ? "Every line this month is matched." : "") : `${unmatched} of ${lines.length} lines are not matched yet.`}{" "}
        {lines.length > 0 && (unmatchedOnly ? <Link href={href(month, false)}>Show all</Link> : unmatched > 0 && <Link href={href(month, true)}>Show only unmatched</Link>)}
      </p>
      <div className="card">
        <table>
          <thead><tr><th>Date</th><th>Line</th><th className="num">Amount</th></tr></thead>
          <tbody>
            {shown.length === 0 && (
              <tr><td colSpan={3} className="hint">
                {lines.length === 0 ? <>No lines for this month. <Link href={`${base}/import`}>Import a statement</Link></> : "Nothing left to match."}
              </td></tr>
            )}
            {shown.map((l) => (
              <tr key={l.id}>
                <td className="nowrap">{DateTime.fromISO(l.postedOn).toFormat("LLL d")}</td>
                <td>
                  {l.description}
                  <div className="hint">
                    {l.account}
                    {l.match && (
                      <>
                        {" · matched to "}
                        <Link href={l.match.type === "deposit" ? `${base}/deposits/${l.match.id}` : `${base}/expenses/${l.match.id}`}>{l.match.label}</Link>
                      </>
                    )}
                    {!l.match && l.suggestions.length === 0 && " · not matched"}
                  </div>
                  {canMatch && l.match && (
                    <form action={removeMatch.bind(null, businessId, l.id)}><button className="link" type="submit">Undo match</button></form>
                  )}
                  {canMatch && !l.match && l.suggestions.map((s) => (
                    <form key={s.id} action={confirmMatch.bind(null, businessId, l.id, s.type, s.id)} className="inline-action">
                      <button className="small" type="submit"><Check size={16} aria-hidden />Match to {s.label}</button>
                    </form>
                  ))}
                </td>
                <td className="num">{formatMoney(l.amountMinor, currency)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
