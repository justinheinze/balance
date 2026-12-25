import { IntentLink as Link } from "@/components/IntentLink";
import { DateTime } from "luxon";
import { notFound } from "next/navigation";
import { getItem, LEAVE_STATUSES, STATUS_LABELS } from "@/core/items";
import { formatMoney } from "@/core/money";
import { can } from "@/core/roles";
import { ledger } from "@/lib/db";
import { requireMembership, keptRead } from "@/lib/session";
import { BackLink, PageHeader } from "@/components/ui";
import { leaveItem, removeItem, restockItem, saveItem } from "../actions";

export default async function ItemPage({ params, searchParams }: {
  params: Promise<{ businessId: string; itemId: string }>;
  searchParams: Promise<{ error?: string; saved?: string }>;
}) {
  const { businessId, itemId } = await params;
  const m = await requireMembership(businessId);
  if (!can(m.role, "viewReports") || !/^[0-9a-f-]{36}$/.test(itemId)) notFound();
  const sp = await searchParams;
  const data = await keptRead(m, "/items/[itemId]#1", [await params, await searchParams], async (db) => {
    const item = await getItem(db, businessId, itemId);
    if (!item) return null;
    const b = (await db.query("SELECT currency, time_zone FROM businesses WHERE id = $1", [businessId])).rows[0] as { currency: string; time_zone: string };
    return { item, currency: b.currency, today: DateTime.now().setZone(b.time_zone).toISODate()! };
  });
  if (!data) notFound();
  const { item: i, today } = data;
  const money = (v: number) => formatMoney(v, data.currency);
  const write = can(m.role, "recordExpense");
  const onHand = i.status === "in_stock";
  const cost = (i.costMinor / 100).toFixed(2);

  return (
    <>
      <BackLink href={`/b/${businessId}/items`}>Items</BackLink>
      <PageHeader
        title={i.name}
        description={<>{i.personal ? "Your own" : STATUS_LABELS[i.status]}{i.leftOn && ` since ${DateTime.fromISO(i.leftOn).toFormat("LLLL d, yyyy")}`}{!i.personal && ` · cost ${money(i.costMinor)}`}</>}
      />
      {sp.error && <p className="error" role="alert">{sp.error}</p>}
      {sp.saved && <p className="notice ok" role="status">{sp.saved}</p>}

      {(i.soldPaymentId || i.lotName || i.expenseId) && (
        <section className="card">
          <table>
            <tbody>
              {i.soldPaymentId && <tr><td>Sold in</td><td><Link href={`/b/${businessId}/payments/${i.soldPaymentId}`}>this payment</Link></td></tr>}
              {i.lotName && <tr><td>Part of</td><td>{i.lotName} (its price was split over the items in it)</td></tr>}
              {i.expenseId && <tr><td>Bought in</td><td><Link href={`/b/${businessId}/expenses/${i.expenseId}`}>this expense</Link></td></tr>}
            </tbody>
          </table>
        </section>
      )}

      <section className="card">
        <h2>Details</h2>
        {!write && (
          <table>
            <tbody>
              <tr><td>Code</td><td>{i.sku ?? "None"}</td></tr>
              <tr><td>Got it</td><td>{DateTime.fromISO(i.acquiredOn).toFormat("LLLL d, yyyy")}</td></tr>
              <tr><td>Where from</td><td>{i.source ?? "Not recorded"}</td></tr>
              {i.note && <tr><td>Note</td><td>{i.note}</td></tr>}
            </tbody>
          </table>
        )}
        {write && (
          <form action={saveItem.bind(null, businessId, i.id)}>
            <div className="field-row">
              <div>
                <label htmlFor="name">What it is</label>
                <input id="name" name="name" required maxLength={200} defaultValue={i.name} />
              </div>
              <div>
                <label htmlFor="sku">Your code</label>
                <input id="sku" name="sku" maxLength={80} defaultValue={i.sku ?? ""} />
              </div>
            </div>
            <div className="field-row">
              <div>
                <label htmlFor="cost">What you paid</label>
                <input id="cost" name="cost" className="num short" inputMode="decimal" pattern="\$?\d{1,9}(\.\d{1,2})?" defaultValue={cost} />
              </div>
              <div>
                <label htmlFor="acq">Date you got it</label>
                <input id="acq" name="acquiredOn" type="date" required defaultValue={i.acquiredOn} max={today} />
              </div>
              <div>
                <label htmlFor="src">Where from</label>
                <input id="src" name="source" maxLength={120} defaultValue={i.source ?? ""} />
              </div>
            </div>
            <label htmlFor="note">Note (optional)</label>
            <textarea id="note" name="note" rows={2} maxLength={500} defaultValue={i.note ?? ""} />
            <label className="choice">
              <input type="checkbox" name="personal" defaultChecked={i.personal} /> This is something of my own, not bought to sell
            </label>
            {i.lotName && <p className="hint">Changing this cost doesn&apos;t change the other items in the lot.</p>}
            <div className="submit-bar"><button className="primary" type="submit">Save</button></div>
          </form>
        )}
      </section>

      {write && onHand && (
        <section className="card no-print">
          <h2>It left without a sale</h2>
          <p className="hint">To record a sale, open the payment it sold in and pick this item there.</p>
          <form action={leaveItem.bind(null, businessId, i.id)}>
            <fieldset>
              <legend>What happened to it?</legend>
              <div className="options">
                {LEAVE_STATUSES.map((s) => (
                  <label className="choice" key={s}><input type="radio" name="status" value={s} required /> {STATUS_LABELS[s]}</label>
                ))}
              </div>
            </fieldset>
            <label htmlFor="on">When</label>
            <input id="on" name="on" type="date" required defaultValue={today} min={i.acquiredOn} max={today} />
            <p className="hint">Donated or lost items count as a cost that month. Items you keep come out of your purchases instead. Your preparer decides about any donation deduction.</p>
            <div className="submit-bar"><button type="submit">Mark it</button></div>
          </form>
        </section>
      )}

      {write && !onHand && (
        <section className="card no-print">
          <form action={restockItem.bind(null, businessId, i.id)}>
            <p className="hint">{i.soldPaymentId ? "Linked to the wrong sale? Putting it back on hand unlinks it." : "Marked by mistake?"}</p>
            <button type="submit">Put it back on hand</button>
          </form>
        </section>
      )}

      {write && !i.soldPaymentId && (
        <section className="card no-print">
          <form action={removeItem.bind(null, businessId, i.id)}>
            <p className="hint">Entered by mistake? Removing it takes it out of the list and every figure.</p>
            <button type="submit" className="danger">Remove item</button>
          </form>
        </section>
      )}
    </>
  );
}
