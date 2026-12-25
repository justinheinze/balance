import { IntentLink as Link } from "@/components/IntentLink";
import { DateTime } from "luxon";
import { notFound } from "next/navigation";
import { describeHomeFacts, loadHomeAndMileage, logsMileage, worksFromHome } from "@/core/home-mileage";
import { formatMoney } from "@/core/money";
import { can } from "@/core/roles";
import { ledger } from "@/lib/db";
import { requireMembership, keptRead } from "@/lib/session";
import { MonthNav, PageHeader } from "@/components/ui";
import { logTrip, removeTrip, saveFacts } from "./actions";

// Facts for a home-based or traveling business, one tax year at a time: the
// home workspace, whole-home costs at their full amount, and miles driven.
// What any of it is worth at tax time is for the preparer.
export default async function HomeAndMileage({ params, searchParams }: {
  params: Promise<{ businessId: string }>;
  searchParams: Promise<{ year?: string; all?: string; error?: string; saved?: string }>;
}) {
  const { businessId } = await params;
  const m = await requireMembership(businessId);
  if (!can(m.role, "viewReports")) notFound();
  const q = await searchParams;
  const data = await keptRead(m, "/home-and-mileage#1", [await params, await searchParams], async (db) => {
    const tz = (await db.query("SELECT time_zone FROM businesses WHERE id = $1", [businessId])).rows[0].time_zone as string;
    const now = DateTime.now().setZone(tz);
    const asked = Number(q.year);
    const year = Number.isInteger(asked) && asked >= 2000 && asked <= now.year + 1 ? asked : now.year;
    const w = (await db.query("SELECT work_locations FROM business_profiles WHERE business_id = $1", [businessId])).rows[0]?.work_locations as string[] | null;
    return { h: await loadHomeAndMileage(db, businessId, year), today: now.toISODate()!, thisYear: now.year, w };
  });
  const { h, today, w } = data;
  const money = (v: number) => formatMoney(v, h.currency);
  const write = can(m.role, "recordExpense");
  const showHome = worksFromHome(w) || h.facts !== null || h.homeCosts.length > 0;
  const showMiles = logsMileage(w) || h.trips.length > 0 || !showHome;
  const f = h.facts;
  const base = `/b/${businessId}/home-and-mileage`;
  // The latest trips; the whole year is one link away (and always in the year-end package).
  const shownTrips = q.all ? h.trips : h.trips.slice(0, 15);
  const tripDate = h.year === data.thisYear ? today : `${h.year}-12-31`;

  return (
    <>
      <PageHeader
        title="Home and mileage"
        description="Facts your preparer needs for a home workspace and business driving. two pans records them; your preparer decides what counts and how."
      />
      {q.error && <p className="error" role="alert">{q.error}</p>}
      {q.saved && <p className="notice ok" role="status">{q.saved}</p>}
      <MonthNav noun="year" prevHref={`${base}?year=${h.year - 1}`} prevLabel={String(h.year - 1)} current={String(h.year)}
        nextHref={`${base}?year=${h.year + 1}`} nextLabel={String(h.year + 1)} />

      {showHome && (
        <section className="card">
          <h2>Home workspace, {h.year}</h2>
          {!write && <p>{describeHomeFacts(f)}</p>}
          {write && (
            <form action={saveFacts.bind(null, businessId)}>
              <input type="hidden" name="taxYear" value={h.year} />
              <div className="field-row">
                <div>
                  <label htmlFor="ws">Workspace (sq ft)</label>
                  <input id="ws" name="workspaceSqFt" className="num short" inputMode="numeric" pattern="\d{1,6}" defaultValue={f?.workspaceSqFt ?? ""} />
                </div>
                <div>
                  <label htmlFor="home">Whole home (sq ft)</label>
                  <input id="home" name="homeSqFt" className="num short" inputMode="numeric" pattern="\d{1,6}" defaultValue={f?.homeSqFt ?? ""} />
                </div>
                <div>
                  <label htmlFor="months">Months used</label>
                  <input id="months" name="monthsUsed" className="num short" inputMode="numeric" pattern="[1-9]|1[0-2]" placeholder="12" defaultValue={f?.monthsUsed ?? ""} />
                </div>
              </div>
              <fieldset>
                <legend>Is the space used only for the business?</legend>
                <div className="options inline">
                  {([["yes", "Yes"], ["no", "No, it's shared"], ["unsure", "Not sure"]] as const).map(([v, l]) => (
                    <label className="choice" key={v}>
                      <input type="radio" name="usedOnlyForBusiness" value={v}
                        defaultChecked={(f?.usedOnlyForBusiness === true && v === "yes") || (f?.usedOnlyForBusiness === false && v === "no") || ((f?.usedOnlyForBusiness ?? null) === null && v === "unsure")} /> {l}
                    </label>
                  ))}
                </div>
              </fieldset>
              <label htmlFor="note">Note for your preparer (optional)</label>
              <textarea id="note" name="note" rows={2} maxLength={1000} defaultValue={f?.note ?? ""} placeholder="For example: the front room, with its own entrance" />
              <p className="hint">Whether the space qualifies, and which method to use, are questions for your preparer. They&apos;re on your preparer list.</p>
              <div className="submit-bar"><button className="primary" type="submit">Save</button></div>
            </form>
          )}
        </section>
      )}

      {showHome && (
        <section className="card">
          <h2>Whole-home costs, {h.year}</h2>
          <table>
            <tbody>
              {h.homeCosts.length === 0 && <tr><td className="hint">No home cost categories yet. They&apos;re added when you save the workspace above.</td></tr>}
              {h.homeCosts.map((c) => (
                <tr key={c.categoryId}><td>{c.name}</td><td className="num">{money(c.amountMinor)}</td></tr>
              ))}
              {h.homeCosts.length > 0 && (
                <tr className="sum"><td>Total</td><td className="num">{money(h.homeCosts.reduce((s, c) => s + c.amountMinor, 0))}</td></tr>
              )}
            </tbody>
          </table>
          <p className="hint">
            Record each home bill at its full amount as an expense in a Home category. These stay off the profit and loss; your
            preparer decides what share belongs to the business.
          </p>
          {write && <div className="add-row no-print"><Link className="button" href={`/b/${businessId}/expenses/new`}>Record a home bill</Link></div>}
        </section>
      )}

      {showMiles && (
        <section className="card">
          <h2>Mileage, {h.year}</h2>
          <p><strong>{h.totalMiles.toLocaleString("en-US")}</strong> business miles from {h.trips.length} trip{h.trips.length === 1 ? "" : "s"}</p>
          {write && (
            <form action={logTrip.bind(null, businessId)} className="no-print">
              <div className="field-row">
                <div>
                  <label htmlFor="trip-date">Date</label>
                  <input id="trip-date" name="date" type="date" required defaultValue={tripDate} max={today} />
                </div>
                <div>
                  <label htmlFor="trip-miles">Miles</label>
                  <input id="trip-miles" name="miles" className="num short" inputMode="decimal" required pattern="\d{1,5}(\.\d)?" placeholder="12.5" />
                </div>
                <div>
                  <label htmlFor="trip-why">Where and why</label>
                  <input id="trip-why" name="purpose" required maxLength={200} autoComplete="off" placeholder="Client visit, north side" />
                </div>
              </div>
              <p className="hint">Round trip, from where the trip started. Don&apos;t add client names or health details.</p>
              <div className="submit-bar"><button className="primary" type="submit">Log trip</button></div>
            </form>
          )}
          <table>
            <thead><tr><th>Date</th><th>Where and why</th><th className="num">Miles</th>{write && <th aria-label="Remove" />}</tr></thead>
            <tbody>
              {h.trips.length === 0 && <tr><td colSpan={write ? 4 : 3} className="hint">No trips logged for {h.year}.</td></tr>}
              {shownTrips.map((t) => (
                <tr key={t.id}>
                  <td>{DateTime.fromISO(t.date).toFormat("LLL d")}</td><td>{t.purpose}</td><td className="num">{t.miles.toLocaleString("en-US")}</td>
                  {write && (
                    <td className="no-print">
                      <form action={removeTrip.bind(null, businessId, t.id)}>
                        <input type="hidden" name="year" value={h.year} />
                        <button type="submit" className="small" aria-label={`Remove the ${t.date} trip`}>Remove</button>
                      </form>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
          {shownTrips.length < h.trips.length && (
            <p><Link href={`${base}?year=${h.year}&all=1`}>Show all {h.trips.length} trips</Link></p>
          )}
          <p className="hint">Whether to use the standard mileage rate or actual vehicle costs, and which trips count, are questions for your preparer.</p>
        </section>
      )}
    </>
  );
}
