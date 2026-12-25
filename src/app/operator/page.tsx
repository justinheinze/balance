import { DateTime } from "luxon";
import { IntentLink as Link } from "@/components/IntentLink";
import { BrandMark } from "@/components/ui";
import { standing, type BillingState, type SubscriptionStatus } from "@/core/billing";
import { sizeLabel } from "@/core/limits";
import { billingOn } from "@/lib/billing";
import { pool } from "@/lib/db";
import { requireOperator } from "@/lib/operator";
import { setFree } from "./actions";

export const metadata = { title: "Operator" };
export const dynamic = "force-dynamic";

const PAGE = 50;
const day = (d: Date | null) => (d ? DateTime.fromJSDate(d).toUTC().toFormat("LLL d, yyyy") : "");
const ago = (d: Date | null) => (d ? DateTime.fromJSDate(d).toRelative({ locale: "en" }) ?? "" : "Never");

function plan(r: Record<string, unknown>, now: Date): string {
  if (!r.trial_ends_at) return "Not started";
  const state: BillingState = {
    trialEndsAt: r.trial_ends_at as Date, complimentary: r.complimentary === true, status: (r.status as SubscriptionStatus | null) ?? null,
    periodEnd: (r.current_period_end as Date | null) ?? null, cancelAtPeriodEnd: r.cancel_at_period_end === true, subscribed: false, locked: r.read_only === true,
  };
  const s = standing(state, now);
  if (s.kind === "free") return "Free";
  if (s.kind === "trial") return s.subscribed ? `Subscribed, first payment ${day(s.endsOn)}` : `Trial, ${s.daysLeft} ${s.daysLeft === 1 ? "day" : "days"} left`;
  if (s.kind === "paid") return s.renewsOn ? `Paying, renews ${day(s.renewsOn)}` : "Paying";
  if (s.kind === "ending") return s.endsOn ? `Cancelled, open until ${day(s.endsOn)}` : "Cancelled";
  if (s.kind === "past_due") return "Payment failed, retrying";
  return s.why === "trial" ? "Read-only: trial ended" : s.why === "canceled" ? "Read-only: cancelled" : "Read-only: unpaid";
}

// For whoever runs this copy: who is using it, how each business stands, and
// what went wrong lately. It shows who and how much, never what is in
// anyone's books, and there is no way from here into a business. Only people
// named in OPERATOR_EMAILS can open it; to anyone else it doesn't exist.
export default async function Operator({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requireOperator();
  const q = await searchParams;
  const search = typeof q.q === "string" ? q.q.slice(0, 100) : "";
  const skip = Math.max(0, Number(typeof q.skip === "string" ? q.skip : 0) || 0);
  const [totals, businesses, errors] = await Promise.all([
    pool.query("SELECT * FROM app.operator_totals()").then((r) => r.rows[0] as Record<string, string>),
    pool.query("SELECT * FROM app.operator_businesses($1, $2, $3)", [search, PAGE + 1, skip]).then((r) => r.rows as Record<string, unknown>[]),
    pool.query("SELECT * FROM app.operator_errors(50)").then((r) => r.rows as Record<string, unknown>[]),
  ]);
  const charging = billingOn();
  const now = new Date();
  const more = businesses.length > PAGE;
  const shown = businesses.slice(0, PAGE);
  const n = (v: unknown) => Number(v ?? 0).toLocaleString("en-US");
  const href = (s: number) => `/operator?${new URLSearchParams({ ...(search ? { q: search } : {}), ...(s ? { skip: String(s) } : {}) })}`;

  return (
    <main className="operator">
      <div className="brand standalone"><BrandMark />two pans</div>
      <header className="page-head">
        <div>
          <h1>Operator</h1>
          <p className="hint">Who is using this copy of two pans and what went wrong lately. Nothing from anyone&apos;s books is shown here.</p>
        </div>
        <div className="actions"><Link href="/">Back to your businesses</Link></div>
      </header>

      <section className="card">
        <h2>Totals</h2>
        <table>
          <tbody>
            <tr><td>People</td><td className="num">{n(totals.people)}</td></tr>
            <tr><td>Businesses</td><td className="num">{n(totals.businesses)}</td></tr>
            <tr><td>Started in the last 30 days</td><td className="num">{n(totals.new_businesses_30d)}</td></tr>
            <tr><td>Sample businesses</td><td className="num">{n(totals.samples)}</td></tr>
            {charging && (
              <>
                <tr><td>In the free trial</td><td className="num">{n(totals.in_trial)}</td></tr>
                <tr><td>Subscribed</td><td className="num">{n(totals.paying)}</td></tr>
                <tr><td>Payment failed, being retried</td><td className="num">{n(totals.past_due)}</td></tr>
                <tr><td>Read-only</td><td className="num">{n(totals.read_only)}</td></tr>
                <tr><td>Free</td><td className="num">{n(totals.complimentary)}</td></tr>
              </>
            )}
            <tr><td>Errors in the last 24 hours</td><td className="num">{n(totals.errors_24h)}</td></tr>
          </tbody>
        </table>
        <p className="hint">
          {charging ? "Billing is on." : "Billing is off on this copy: nobody is charged or limited."}{" "}
          <a href="/api/health">Health check</a>
        </p>
      </section>

      <section className="card">
        <h2>Businesses</h2>
        <form className="filter-row" method="get" action="/operator">
          <label htmlFor="operator-q">Business name or owner&apos;s email</label>
          <input id="operator-q" name="q" defaultValue={search} />
          <button type="submit">Search</button>
          {search && <Link href="/operator">Show all</Link>}
        </form>
        {shown.length === 0 ? <p className="hint">{search ? "Nothing matches that." : "No businesses yet."}</p> : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Business</th><th>Owners</th><th>Started</th><th>Last active</th>
                  <th className="num">Members</th><th className="num">Entries</th><th className="num">Receipts</th>
                  {charging && <><th>Plan</th><th></th></>}
                </tr>
              </thead>
              <tbody>
                {shown.map((b) => (
                  <tr key={b.business_id as string}>
                    <td>{b.name as string}{b.sample === true && <> <span className="badge">Sample</span></>}</td>
                    <td>{(b.owners as string[]).join(", ")}</td>
                    <td className="nowrap">{day(b.created_at as Date)}</td>
                    <td className="nowrap">{ago(b.last_activity as Date | null)}</td>
                    <td className="num">{n(b.members)}</td>
                    <td className="num">{n(b.entries)}</td>
                    <td className="num nowrap">{sizeLabel(Number(b.storage_bytes ?? 0))}</td>
                    {charging && (
                      <>
                        <td>{plan(b, now)}</td>
                        <td>
                          <form action={setFree.bind(null, b.business_id as string, b.complimentary !== true)}>
                            <button className="small" type="submit">{b.complimentary === true ? "Charge again" : "Make free"}</button>
                          </form>
                        </td>
                      </>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {(skip > 0 || more) && (
          <p>
            {skip > 0 && <Link href={href(Math.max(0, skip - PAGE))}>Newer</Link>}
            {skip > 0 && more && " · "}
            {more && <Link href={href(skip + PAGE)}>Older</Link>}
          </p>
        )}
        {charging && <p className="hint">A free business is never charged and never read-only. Use it for your own books or a friend&apos;s.</p>}
      </section>

      <section className="card">
        <h2>Errors</h2>
        {errors.length === 0 ? <p className="hint">Nothing has gone wrong in the last 30 days.</p> : (
          <div className="table-wrap">
            <table>
              <thead><tr><th>Last seen</th><th className="num">Times</th><th>Where</th><th>What</th></tr></thead>
              <tbody>
                {errors.map((e) => (
                  <tr key={String(e.id)}>
                    <td className="nowrap">{ago(e.last_at as Date)}</td>
                    <td className="num">{n(e.seen)}</td>
                    <td>{[e.method, e.path].filter(Boolean).join(" ")}{e.kind ? ` (${e.kind})` : ""}</td>
                    <td>{e.message as string}{e.digest ? <span className="hint"> Code {e.digest as string}</span> : null}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="hint">Kept for 30 days. The same failure in the same place within an hour is counted once.</p>
      </section>
    </main>
  );
}
