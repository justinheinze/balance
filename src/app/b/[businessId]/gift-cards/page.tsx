import { IntentLink as Link } from "@/components/IntentLink";
import { DateTime } from "luxon";
import { notFound } from "next/navigation";
import { liabilityBalances } from "@/core/liabilities";
import { formatMoney } from "@/core/money";
import { can } from "@/core/roles";
import { ledger } from "@/lib/db";
import { requireMembership, keptRead } from "@/lib/session";
import { PageHeader } from "@/components/ui";
import { AdjustForm } from "../packages/AdjustForm";

// What's still owed on gift cards sold: one total, or each card by its code
// when the business keeps them per card.
export default async function GiftCards({ params, searchParams }: {
  params: Promise<{ businessId: string }>;
  searchParams: Promise<{ error?: string; saved?: string }>;
}) {
  const { businessId } = await params;
  const m = await requireMembership(businessId);
  if (!can(m.role, "viewReports")) notFound();
  const q = await searchParams;
  const { b, today } = await keptRead(m, "/gift-cards#1", [await params, await searchParams], async (db) => {
    const tz = (await db.query("SELECT time_zone FROM businesses WHERE id = $1", [businessId])).rows[0].time_zone as string;
    const now = DateTime.now().setZone(tz);
    return { b: await liabilityBalances(db, businessId, now.plus({ days: 1 }).toISODate()!), today: now.toISODate()! };
  });
  const money = (v: number) => formatMoney(v, b.currency);
  const perCard = b.tracking === "per_card";
  const cards = b.giftCards.cards;
  const linked = cards.filter((c) => c.giftCardId);

  return (
    <>
      <PageHeader title="Gift cards" description="What clients can still spend on gift cards they bought." />
      {q.saved && <p className="notice ok" role="status">{q.saved}</p>}
      {q.error && <p className="error" role="alert">{q.error}</p>}
      {!perCard && can(m.role, "editTaxSettings") && (
        <p className="hint no-print">
          Balances are kept as one total. To see each card, <Link href={`/b/${businessId}/settings/tax`}>keep them by code</Link>.
        </p>
      )}
      <section className="card">
        <h2>Still owed</h2>
        <table>
          {perCard || linked.length > 0 ? (
            <>
              <thead><tr><th>Card</th><th className="num">Sold</th><th className="num">Spent</th><th className="num">Owed</th></tr></thead>
              <tbody>
                {cards.length === 0 && <tr><td colSpan={4} className="hint">No gift cards sold yet.</td></tr>}
                {cards.map((c) => (
                  <tr key={c.giftCardId ?? "none"}>
                    <td>{c.reference}{c.client && <div className="hint">{c.client}</div>}{c.adjustedMinor !== 0 && <div className="hint">{money(c.adjustedMinor)} expired or corrected</div>}</td>
                    <td className="num">{money(c.loadedMinor)}</td>
                    <td className="num">{money(c.spentMinor)}</td>
                    <td className="num">{money(c.balanceMinor)}</td>
                  </tr>
                ))}
                <tr className="sum net"><td colSpan={3}>Total owed on gift cards</td><td className="num">{money(b.giftCards.totalMinor)}</td></tr>
              </tbody>
            </>
          ) : (
            <tbody>
              <tr><td>Sold, after refunds</td><td className="num">{money(cards.reduce((t, c) => t + c.loadedMinor, 0))}</td></tr>
              <tr><td>Spent on services and products</td><td className="num">{money(-cards.reduce((t, c) => t + c.spentMinor, 0))}</td></tr>
              {cards.some((c) => c.adjustedMinor !== 0) && <tr><td>Expired or corrected</td><td className="num">{money(cards.reduce((t, c) => t + c.adjustedMinor, 0))}</td></tr>}
              <tr className="sum net"><td>Total owed on gift cards</td><td className="num">{money(b.giftCards.totalMinor)}</td></tr>
            </tbody>
          )}
        </table>
        {perCard && cards.some((c) => !c.giftCardId) && (
          <p className="hint">&quot;Not linked to a card&quot; is gift cards sold or spent without a code, such as before you kept them by code.</p>
        )}
        {can(m.role, "adjustBalances") && (
          <AdjustForm businessId={businessId} kind="gift_card" currency={b.currency} today={today} balance={money(b.giftCards.totalMinor)}
            cards={linked.map((c) => ({ id: c.giftCardId!, label: `${c.reference} (${money(c.balanceMinor)})` }))} />
        )}
        <p className="hint">
          two pans never writes off unused cards on its own. Whether they count as income, or have to be reported to the state, is a question for your preparer.{" "}
          <Link href={`/b/${businessId}/reports/balances`}>All balances owed</Link>
        </p>
      </section>
    </>
  );
}
