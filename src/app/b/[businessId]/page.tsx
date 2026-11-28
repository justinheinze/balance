import Link from "next/link";
import { redirect } from "next/navigation";
import { loadInbox } from "@/core/inbox";
import { formatMoney } from "@/core/money";
import { can } from "@/core/roles";
import { ledger } from "@/lib/db";
import { requireMembership } from "@/lib/session";
import { planFor, PROFILE_SOURCE_COLUMNS } from "@/lib/sources";
import { Plus } from "lucide-react";
import { PageHeader } from "@/components/ui";

export default async function Today({ params, searchParams }: {
  params: Promise<{ businessId: string }>;
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const { businessId } = await params;
  const justFilled = (await searchParams).sample === "1";
  const m = await requireMembership(businessId);
  // The accountant's home is Reports.
  if (m.role === "accountant") redirect(`/b/${businessId}/reports`);
  // Staff see only what they entered today (enforced by RLS); others see everyone's.
  const rows = await ledger.tx(m.actor, async (db) =>
    (
      await db.query(
        `SELECT p.id, p.occurred_at, p.gross_minor, p.currency, pa.display_name,
                (SELECT time_zone FROM businesses WHERE id = $1) AS tz
           FROM payments p LEFT JOIN parties pa ON pa.id = p.party_id
          WHERE p.business_id = $1 AND p.voided_at IS NULL AND app.local_date($1, p.occurred_at) = app.local_date($1, now())
          ORDER BY p.occurred_at DESC`,
        [businessId],
      )
    ).rows,
  );
  // Owners and bookkeepers see how much is waiting in the inbox.
  const { waiting, history } = can(m.role, "reviewInbox")
    ? await ledger.tx(m.actor, async (db) => {
        const p = (await db.query(`SELECT ${PROFILE_SOURCE_COLUMNS} FROM business_profiles WHERE business_id = $1`, [businessId])).rows[0];
        const { features, steps } = planFor(p);
        const step = steps.find((s) => s.purpose === "history");
        // Until the first history file comes in, remind the owner they said they're bringing records over.
        const started = step && (await db.query("SELECT 1 FROM connections WHERE business_id = $1 AND adapter_key = 'history' LIMIT 1", [businessId])).rowCount;
        return {
          waiting: (await loadInbox(db, businessId, { bank: features.bank, deposits: features.deposits })).items.length,
          history: can(m.role, "importCsv") && step && !started ? step.label : null,
        };
      })
    : { waiting: 0, history: null };
  const total = rows.reduce((s, r) => s + Number(r.gross_minor), 0);
  const currency = rows[0]?.currency ?? "USD";
  return (
    <>
      <PageHeader
        title="Today"
        actions={can(m.role, "recordPayment") && (
          <Link className="button primary" href={`/b/${businessId}/payments/new`}><Plus size={18} aria-hidden />Record a payment</Link>
        )}
      />
      {justFilled && (
        <p className="notice ok" role="status">
          Your sample business is ready, with made-up books from January to today that follow your answers. Try{" "}
          <Link href={`/b/${businessId}/inbox`}>the inbox</Link>, <Link href={`/b/${businessId}/reports`}>Reports</Link> and{" "}
          <Link href={`/b/${businessId}/payments`}>Payments</Link>.
        </p>
      )}
      {history && (
        <p className="notice">
          {history} can come over whenever you're ready. <Link href={`/b/${businessId}/import/history`}>Bring in your history</Link>
        </p>
      )}
      {waiting > 0 && (
        <p className="notice">
          {waiting === 1 ? "1 item is" : `${waiting} items are`} waiting for review. <Link href={`/b/${businessId}/inbox`}>Open the inbox</Link>
        </p>
      )}
      <div className="card">
        <table>
          <thead><tr><th>Time</th><th>Client</th><th className="num">Amount</th></tr></thead>
          <tbody>
            {rows.length === 0 && <tr><td colSpan={3} className="hint">No payments recorded today.</td></tr>}
            {rows.map((r) => (
              <tr key={r.id}>
                <td className="nowrap">{new Date(r.occurred_at).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: r.tz })}</td>
                <td>{r.display_name ?? "Walk-in"}</td>
                <td className="num">{formatMoney(Number(r.gross_minor), r.currency)}</td>
              </tr>
            ))}
            {rows.length > 0 && <tr className="sum"><td colSpan={2}>Total</td><td className="num">{formatMoney(total, currency)}</td></tr>}
          </tbody>
        </table>
      </div>
    </>
  );
}
