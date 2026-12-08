import { loadTerms } from "@/core/business-types";
import { randomUUID } from "node:crypto";
import Link from "next/link";
import { DateTime } from "luxon";
import { notFound } from "next/navigation";
import { listCategories } from "@/core/categories";
import { formatMoney } from "@/core/money";
import { formatRate } from "@/core/sales-tax";
import { paymentDetail } from "@/core/payments";
import { can } from "@/core/roles";
import { ledger } from "@/lib/db";
import { requireMembership } from "@/lib/session";
import { CategoryPicker, VoidForm } from "../../_components/Fixes";
import { RefundForm } from "./RefundForm";
import { BackLink, PageHeader } from "@/components/ui";

const KIND_NAMES: Record<string, string> = {
  service: "Service", product: "Product", tip: "Tip", sales_tax: "Sales tax", discount: "Discount",
  gift_card_sale: "Gift card sold", package_sale: "Package or membership sold", room_rent: "Room rent",
  digital_sale: "App or software sale", in_app_purchase: "In-app purchase", subscription: "Subscription", store_tax: "Tax the store collected",
};
const TENDER_LABELS: Record<string, string> = { card: "Card", cash: "Cash", check: "Check", transfer: "Bank transfer", gift_card: "Gift card", other: "Other" };

export default async function Payment({ params }: { params: Promise<{ businessId: string; paymentId: string }> }) {
  const { businessId, paymentId } = await params;
  const m = await requireMembership(businessId);
  if (!can(m.role, "viewReports") || !/^[0-9a-f-]{36}$/.test(paymentId)) notFound();
  const data = await ledger.tx(m.actor, async (db) => {
    const p = await paymentDetail(db, businessId, paymentId);
    if (!p) return null;
    const tz = (await db.query("SELECT time_zone FROM businesses WHERE id = $1", [businessId])).rows[0].time_zone as string;
    const invoice = (await db.query(
      `SELECT i.id, i.number FROM invoice_payments ip JOIN invoices i ON i.id = ip.invoice_id WHERE ip.payment_id = $1 AND ip.voided_at IS NULL`, [paymentId],
    )).rows[0] as { id: string; number: string } | undefined;
    return { p, tz, categories: await listCategories(db, businessId), terms: await loadTerms(db, businessId), invoice };
  });
  if (!data) notFound();
  const { p, tz, categories, terms, invoice } = data;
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
