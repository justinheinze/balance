import { loadTerms } from "@/core/business-types";
import { randomUUID } from "node:crypto";
import { IntentLink as Link } from "@/components/IntentLink";
import { DateTime } from "luxon";
import { notFound } from "next/navigation";
import { listCategories } from "@/core/categories";
import { formatMoney } from "@/core/money";
import { formatRate } from "@/core/sales-tax";
import { paymentDetail } from "@/core/payments";
import { itemsSoldIn, saleCandidates } from "@/core/items";
import { markPersonalSale, sellItem, unsellItem } from "../../items/actions";
import { can } from "@/core/roles";
import { ledger } from "@/lib/db";
import { requireMembership, keptRead } from "@/lib/session";
import { CategoryPicker, VoidForm } from "../../_components/Fixes";
import { RefundForm } from "./RefundForm";
import { BackLink, PageHeader } from "@/components/ui";

const KIND_NAMES: Record<string, string> = {
  service: "Service", product: "Product", tip: "Tip", sales_tax: "Sales tax", discount: "Discount",
  gift_card_sale: "Gift card sold", package_sale: "Package or membership sold", room_rent: "Room rent",
  digital_sale: "App or software sale", in_app_purchase: "In-app purchase", subscription: "Subscription", store_tax: "Tax the store collected",
  shipping: "Shipping charged", royalty: "Royalties",
};
const TENDER_LABELS: Record<string, string> = { card: "Card", cash: "Cash", check: "Check", transfer: "Bank transfer", gift_card: "Gift card", other: "Other" };

export default async function Payment({ params, searchParams }: {
  params: Promise<{ businessId: string; paymentId: string }>;
  searchParams: Promise<{ item?: string; error?: string; saved?: string }>;
}) {
  const { businessId, paymentId } = await params;
  const sp = await searchParams;
  const m = await requireMembership(businessId);
  if (!can(m.role, "viewReports") || !/^[0-9a-f-]{36}$/.test(paymentId)) notFound();
  const data = await keptRead(m, "/payments/[paymentId]#1", [await params, await searchParams], async (db) => {
    const p = await paymentDetail(db, businessId, paymentId);
    if (!p) return null;
    const tz = (await db.query("SELECT time_zone FROM businesses WHERE id = $1", [businessId])).rows[0].time_zone as string;
    const invoice = (await db.query(
      `SELECT i.id, i.number FROM invoice_payments ip JOIN invoices i ON i.id = ip.invoice_id WHERE ip.payment_id = $1 AND ip.voided_at IS NULL`, [paymentId],
    )).rows[0] as { id: string; number: string } | undefined;
    // Items: shown for a business that sells on marketplaces or keeps items.
    const sells = (await db.query(
      `SELECT bp.business_type = 'marketplace' OR 'marketplace' = ANY (bp.also_does) OR EXISTS (SELECT 1 FROM items WHERE business_id = $1 AND voided_at IS NULL) AS yes,
              (SELECT personal FROM payments WHERE business_id = $1 AND id = $2) AS personal,
              (SELECT listing_title FROM payments WHERE business_id = $1 AND id = $2) AS listing_title,
              (SELECT listing_sku FROM payments WHERE business_id = $1 AND id = $2) AS listing_sku
         FROM business_profiles bp WHERE bp.business_id = $1`, [businessId, paymentId],
    )).rows[0] as { yes: boolean; personal: boolean; listing_title: string | null; listing_sku: string | null } | undefined;
    const items = sells?.yes
      ? { personal: sells.personal, listing: sells.listing_title, listingSku: sells.listing_sku, sold: await itemsSoldIn(db, businessId, paymentId), candidates: await saleCandidates(db, businessId, paymentId, (sp.item ?? "").slice(0, 80)) }
      : null;
    return { p, tz, categories: await listCategories(db, businessId), terms: await loadTerms(db, businessId), invoice, items };
  });
  if (!data) notFound();
  const { p, tz, categories, terms, invoice, items } = data;
  const KINDS: Record<string, string> = { ...KIND_NAMES, room_rent: terms.rentLabel };
  const money = (v: number) => formatMoney(v, p.currency);
  const canFix = can(m.role, "editCategories") && !p.voided;
  const refundable = p.lines.filter((l) => l.amountMinor > 0 && l.amountMinor - l.refundedMinor > 0);

  return (
    <>
      <BackLink href={`/b/${businessId}/payments?month=${p.date.slice(0, 7)}`}>Payments</BackLink>
      <PageHeader
        title={`${p.client ?? "Walk-in"} · ${money(p.grossMinor)}`}
        description={<>{DateTime.fromISO(p.date).toFormat("LLLL d, yyyy")} at {p.time} · {p.enteredHere ? "entered here" : "imported"}{p.inDeposit && " · part of a deposit"}</>}
      />
      {invoice && <p className="notice" role="note">Pays invoice <Link href={`/b/${businessId}/invoices/${invoice.id}`}>{invoice.number}</Link>.</p>}
      {sp.error && <p className="error" role="alert">{sp.error}</p>}
      {sp.saved && <p className="notice ok" role="status">{sp.saved}</p>}
      {p.voided && <p className="error" role="status">Voided{p.voided.reason && `: ${p.voided.reason}`}. This payment is not counted in any report.</p>}

      <section className="card">
        <h2>What it was for</h2>
        {p.lines.map((l) => (
          <div key={l.id} className="item">
            <div className="item-head">
              <strong>{KINDS[l.kind] ?? l.kind}</strong><span className="num">{money(l.amountMinor)}</span>
            </div>
            {l.refundedMinor > 0 && <div className="hint">{money(l.refundedMinor)} refunded</div>}
            {(l.taxable !== null || l.salesTaxRate) && (
              <div className="hint">
                {l.kind === "sales_tax" ? "Collected" : l.taxable ? "Taxable" : "Not taxable"}
                {l.salesTaxRate && ` at ${l.salesTaxRate.name} (${formatRate(l.salesTaxRate.milliPct)})`}
              </div>
            )}
            {canFix
              ? <CategoryPicker businessId={businessId} table="payment_lines" recordId={l.id} current={l.categoryId} categories={categories}
                  label={`Category for ${KINDS[l.kind] ?? l.kind}`} />
              : <div className="hint">{l.category ?? "Uncategorized"}</div>}
          </div>
        ))}
      </section>

      {items && !p.voided && (
        <section className="card">
          <h2>Item sold</h2>
          {items.listing && <p>Listing: {items.listing}{items.listingSku && <span className="hint"> · {items.listingSku}</span>}</p>}
          {items.personal && <p className="notice" role="note">A sale of your own things: off the profit and loss, listed for your preparer.</p>}
          {items.sold.length === 0 && <p className="hint">No item linked. Linking the item counts what it cost in the month it sold.</p>}
          {items.sold.length > 0 && (
            <table>
              <tbody>
                {items.sold.map((i) => (
                  <tr key={i.id}>
                    <td><Link href={`/b/${businessId}/items/${i.id}`}>{i.name}</Link>{i.sku && <span className="hint"> · {i.sku}</span>}</td>
                    <td className="num">{i.personal ? "Your own" : money(i.costMinor)}</td>
                    {can(m.role, "recordExpense") && (
                      <td className="no-print"><form action={unsellItem.bind(null, businessId, p.id, i.id)}><button className="small" type="submit">Unlink</button></form></td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {can(m.role, "recordExpense") && (
            <div className="no-print">
              <form method="get" className="field-row">
                <div>
                  <label htmlFor="item-q">Find an item on hand</label>
                  <input id="item-q" name="item" defaultValue={sp.item ?? ""} maxLength={80} placeholder="Name or code" />
                </div>
                <div className="submit-bar"><button type="submit">Search</button></div>
              </form>
              {items.candidates.length === 0
                ? <p className="hint">No items on hand{sp.item ? " match" : ""}. <Link href={`/b/${businessId}/items`}>Add items</Link></p>
                : (
                  <form action={sellItem.bind(null, businessId, p.id)}>
                    <label htmlFor="item-pick">Which item sold?</label>
                    <select id="item-pick" name="itemId" required>
                      {items.candidates.map((i) => (
                        <option key={i.id} value={i.id}>{i.name}{i.sku ? ` (${i.sku})` : ""}{i.personal ? ", your own" : ` · ${money(i.costMinor)}`}</option>
                      ))}
                    </select>
                    <div className="submit-bar"><button type="submit">Link item</button></div>
                  </form>
                )}
              <form action={markPersonalSale.bind(null, businessId, p.id)}>
                <input type="hidden" name="personal" value={items.personal ? "no" : "yes"} />
                <p className="hint">
                  {items.personal
                    ? "Was this a business sale after all?"
                    : "Sold something of your own, like clothes you wore? Mark it so it stays off the profit and loss."}
                </p>
                <button className="small" type="submit">{items.personal ? "Count it as a business sale" : "This was my own things"}</button>
              </form>
            </div>
          )}
        </section>
      )}

      <section className="card">
        <h2>How it was paid</h2>
        <table>
          <tbody>
            {p.tenders.map((t, i) => (
              <tr key={i}><td>{TENDER_LABELS[t.tender] ?? t.tender}{t.cardLastFour && ` ••${t.cardLastFour}`}</td><td className="num">{money(t.amountMinor)}</td></tr>
            ))}
          </tbody>
        </table>
      </section>

      <section className="card">
        <h2>Refunds</h2>
        {p.refunds.length === 0 && <p className="hint">None.</p>}
        {p.refunds.length > 0 && (
          <table>
            <tbody>
              {p.refunds.map((r) => (
                <tr key={r.id}><td>{DateTime.fromISO(r.date).toFormat("LLL d, yyyy")}</td><td>{TENDER_LABELS[r.tender] ?? r.tender}</td><td className="num">{money(r.amountMinor)}</td></tr>
              ))}
            </tbody>
          </table>
        )}
        {can(m.role, "recordExpense") && !p.voided && refundable.length > 0 && (
          <RefundForm businessId={businessId} paymentId={p.id} entryId={randomUUID()}
            today={DateTime.now().setZone(tz).toISODate()!} minDate={p.date}
            lines={refundable.map((l) => ({ key: l.key, label: KINDS[l.kind] ?? l.kind, left: money(l.amountMinor - l.refundedMinor) }))}
            tenders={Object.entries(TENDER_LABELS)} defaultTender={p.tenders[0]?.tender ?? "card"} />
        )}
      </section>

      {can(m.role, "recordExpense") && !p.voided && !p.inDeposit && p.refunds.length === 0 && (
        <section className="card"><VoidForm businessId={businessId} table="payments" id={p.id} what="payment" /></section>
      )}
    </>
  );
}
