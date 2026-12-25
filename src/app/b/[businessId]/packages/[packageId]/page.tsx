import { headingTerms, loadTerms } from "@/core/business-types";
import { IntentLink as Link } from "@/components/IntentLink";
import { DateTime } from "luxon";
import { notFound } from "next/navigation";
import { clientPackage } from "@/core/liabilities";
import { formatMoney } from "@/core/money";
import { can } from "@/core/roles";
import { ledger } from "@/lib/db";
import { requireMembership, keptRead } from "@/lib/session";
import { BackLink, PageHeader } from "@/components/ui";
import { recordSessionUse, undoSession } from "../actions";
import { AdjustForm } from "../AdjustForm";

const UUID = /^[0-9a-f-]{36}$/;

// One client's package: sessions used and left, each use, and (for an owner
// or bookkeeper) undo and balance changes. Front desk staff see sessions, not money.
export default async function PackageDetail({ params, searchParams }: {
  params: Promise<{ businessId: string; packageId: string }>;
  searchParams: Promise<{ error?: string; saved?: string }>;
}) {
  const { businessId, packageId } = await params;
  const m = await requireMembership(businessId);
  if (!can(m.role, "useSessions") || !UUID.test(packageId)) notFound();
  const q = await searchParams;
  const { p, practitioners, today, terms } = await keptRead(m, "/packages/[packageId]#1", [await params, await searchParams], async (db) => {
    const p = await clientPackage(db, businessId, packageId);
    const practitioners = (await db.query(
      "SELECT id, display_name AS name FROM parties WHERE business_id = $1 AND type = 'practitioner' AND voided_at IS NULL ORDER BY lower(display_name)",
      [businessId],
    )).rows as { id: string; name: string }[];
    const tz = (await db.query("SELECT time_zone FROM businesses WHERE id = $1", [businessId])).rows[0].time_zone as string;
    return { p, practitioners, today: DateTime.now().setZone(tz).toISODate()!, terms: await loadTerms(db, businessId) };
  });
  if (!p) notFound();
  const money = (v: number) => formatMoney(v, p.currency);
  const left = p.sessionsTotal - p.sessionsUsed;
  const books = can(m.role, "adjustBalances");
  const showMoney = can(m.role, "viewReports");
  const date = (d: string) => DateTime.fromISO(d).toFormat("LLL d, yyyy");

  return (
    <>
      <BackLink href={`/b/${businessId}/packages`}>Packages</BackLink>
      <PageHeader title={p.name} description={`${p.client ?? "No client"}. ${p.kind === "membership" ? "Membership" : "Package"} sold ${date(p.soldOn)}.`} />
      {q.saved && <p className="notice ok" role="status">{q.saved}</p>}
      {q.error && <p className="error" role="alert">{q.error}</p>}

      <section className="card">
        <h2>Sessions</h2>
        <table>
          <tbody>
            <tr><td>Included</td><td className="num">{p.sessionsTotal}</td></tr>
            <tr><td>Used</td><td className="num">{p.sessionsUsed}</td></tr>
            <tr className="sum"><td>Left</td><td className="num">{left}</td></tr>
          </tbody>
        </table>
        {left > 0 ? (
          <form action={recordSessionUse.bind(null, businessId)}>
            <input type="hidden" name="packageId" value={p.id} />
            <div className="field-row">
              <div>
                <label htmlFor="use-date">Date</label>
                <input id="use-date" name="date" type="date" defaultValue={today} max={today} min={p.soldOn} required />
              </div>
              <div>
                <label htmlFor="use-sessions">Sessions</label>
                <select id="use-sessions" name="sessions" defaultValue="1">
                  {Array.from({ length: Math.min(left, 20) }, (_, i) => i + 1).map((n) => <option key={n} value={n}>{n}</option>)}
                </select>
              </div>
              {practitioners.length > 0 && (
                <div>
                  <label htmlFor="use-practitioner">{headingTerms(terms).Person}</label>
                  <select id="use-practitioner" name="practitionerId" defaultValue="">
                    <option value="">Not recorded</option>
                    {practitioners.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                  </select>
                </div>
              )}
            </div>
            <div className="submit-bar"><button className="primary" type="submit">Use a session</button></div>
          </form>
        ) : (
          <p className="empty">Every session has been used.</p>
        )}
      </section>

      <section className="card">
        <h2>Sessions used</h2>
        <table>
          <thead><tr><th>Date</th><th>{headingTerms(terms).Person}</th><th className="num">Sessions</th>{showMoney && <th className="num">Counted as income</th>}{books && <th aria-label="Undo" />}</tr></thead>
          <tbody>
            {p.uses.length === 0 && <tr><td colSpan={5} className="hint">None yet.</td></tr>}
            {p.uses.map((u) => (
              <tr key={u.id} className={u.voided ? "voided" : undefined}>
                <td className="nowrap">{date(u.date)}{u.voided && <span className="badge">Undone</span>}</td>
                <td>{u.practitioner ?? "—"}</td>
                <td className="num">{u.sessions}</td>
                {showMoney && <td className="num">{money(u.valueMinor)}</td>}
                {books && (
                  <td className="num">
                    {!u.voided && (
                      <form action={undoSession.bind(null, businessId, p.id)} className="inline">
                        <input type="hidden" name="id" value={u.id} />
                        <button type="submit" className="link">Undo</button>
                      </form>
                    )}
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
        {showMoney && <p className="hint">On accrual books each session counts as income when used. On cash books the whole package counted when it was sold.</p>}
      </section>

      {showMoney && (
        <section className="card">
          <h2>Balance</h2>
          <table>
            <tbody>
              <tr><td>Paid, after refunds</td><td className="num">{money(p.priceMinor)}</td></tr>
              <tr><td>Sessions used</td><td className="num">{money(-p.earnedMinor)}</td></tr>
              {p.adjustedMinor !== 0 && <tr><td>Expired or corrected</td><td className="num">{money(p.adjustedMinor)}</td></tr>}
              <tr className="sum"><td>Still owed to the client</td><td className="num">{money(p.balanceMinor)}</td></tr>
            </tbody>
          </table>
          {books && p.balanceMinor !== 0 && <AdjustForm businessId={businessId} kind="package" targetId={p.id} currency={p.currency} today={today} balance={money(p.balanceMinor)} />}
          <p className="hint">
            two pans never writes off what&apos;s left on its own. Whether and when an unused balance counts as income is a question for your preparer.{" "}
            <Link href={`/b/${businessId}/reports/balances`}>All balances owed</Link>
          </p>
        </section>
      )}
    </>
  );
}
