"use client";
import { useActionState, useMemo, useState } from "react";
import { Plus, X } from "lucide-react";
import { formatMoney, parseAmount } from "@/core/money";
import { parseQuantity, totals } from "@/core/invoice-math";
import type { InvoiceFormState } from "../actions";

export interface InvoiceFormLine { kind: "service" | "product"; description: string; quantity: string; price: string; categoryId: string; taxable: boolean }

const blank = (kind: "service" | "product", categoryId: string): InvoiceFormLine => ({ kind, description: "", quantity: "1", price: "", categoryId, taxable: false });

/** A draft invoice: who, when, lines, sales tax and a note. Totals update as you type. */
export function InvoiceForm({ action, currency, clients, categories, rates, defaults, initial, entryId }: {
  action: (prev: InvoiceFormState, form: FormData) => Promise<InvoiceFormState>;
  currency: string;
  clients: { id: string; name: string; email: string | null }[];
  categories: { id: string; name: string }[];
  rates: { id: string; name: string; label: string; milliPct: number }[];
  /** Default categories for a new service or product line, and whether each kind starts taxable. */
  defaults: { service: string; product: string; taxService: boolean; taxProduct: boolean };
  initial: { clientId: string; issuedOn: string; dueOn: string; rateId: string; note: string; lines: InvoiceFormLine[] };
  /** Makes adding a new client with this save one client, however often Save is pressed. */
  entryId: string;
}) {
  const [state, formAction, pending] = useActionState(action, {});
  const [clientId, setClientId] = useState(initial.clientId);
  const [rateId, setRateId] = useState(initial.rateId);
  const [lines, setLines] = useState<InvoiceFormLine[]>(initial.lines.length ? initial.lines : [blank("service", defaults.service)]);
  const set = (i: number, patch: Partial<InvoiceFormLine>) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  const add = (kind: "service" | "product") =>
    setLines((ls) => [...ls, { ...blank(kind, kind === "service" ? defaults.service : defaults.product), taxable: kind === "service" ? defaults.taxService : defaults.taxProduct }]);

  const rate = rates.find((r) => r.id === rateId) ?? null;
  const parsed = lines.map((l) => {
    let unit: number | null = null;
    try { unit = l.price.trim() ? parseAmount(l.price, currency) : null; } catch { unit = null; }
    return { quantityMilli: parseQuantity(l.quantity), unitMinor: unit, taxable: l.taxable };
  });
  const sums = useMemo(() => totals(parsed.map((p) => ({ quantityMilli: p.quantityMilli ?? 0, unitMinor: p.unitMinor !== null && p.unitMinor >= 0 ? p.unitMinor : 0, taxable: p.taxable })), rate?.milliPct ?? null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [JSON.stringify(parsed), rate?.milliPct]);
  const money = (v: number) => formatMoney(v, currency);

  return (
    <form action={formAction}>
      <input type="hidden" name="entryId" value={entryId} />
      <input type="hidden" name="lines" value={JSON.stringify(lines)} />
      <section className="card">
        <label htmlFor="client">Bill to</label>
        <select id="client" name="clientId" value={clientId} onChange={(e) => setClientId(e.target.value)}>
          <option value="">A new client</option>
          {clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
        {!clientId && (
          <div className="row">
            <div><label htmlFor="newClient">Client name</label><input id="newClient" name="newClientName" maxLength={120} required autoComplete="off" /></div>
            <div><label htmlFor="newEmail">Email (optional)</label><input id="newEmail" name="newClientEmail" type="email" maxLength={200} autoComplete="off" /></div>
            <span />
          </div>
        )}
        <div className="row">
          <div><label htmlFor="issuedOn">Invoice date</label><input id="issuedOn" name="issuedOn" type="date" required defaultValue={initial.issuedOn} /></div>
          <div><label htmlFor="dueOn">Due</label><input id="dueOn" name="dueOn" type="date" required defaultValue={initial.dueOn} /></div>
          <span />
        </div>
      </section>

      <section className="card">
        <h2>What it&apos;s for</h2>
        {lines.map((l, i) => (
          <div className="entry-line" key={i}>
            <label htmlFor={`desc-${i}`}>{l.kind === "service" ? "Service" : "Product"}</label>
            <input id={`desc-${i}`} value={l.description} maxLength={300} required placeholder={l.kind === "service" ? "e.g. Family photo session, 2 hours" : "e.g. 8x10 prints"}
              onChange={(e) => set(i, { description: e.target.value })} />
            <div className="row wide">
              <div>
                <label htmlFor={`cat-${i}`}>Category</label>
                <select id={`cat-${i}`} value={l.categoryId} onChange={(e) => set(i, { categoryId: e.target.value })}>
                  <option value="">Decide later</option>
                  {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
              </div>
              <div>
                <label htmlFor={`qty-${i}`}>Quantity</label>
                <input id={`qty-${i}`} inputMode="decimal" value={l.quantity} onChange={(e) => set(i, { quantity: e.target.value })} aria-invalid={parsed[i]!.quantityMilli === null} />
              </div>
              <div>
                <label htmlFor={`price-${i}`}>Price each</label>
                <input id={`price-${i}`} inputMode="decimal" placeholder="0.00" value={l.price} onChange={(e) => set(i, { price: e.target.value })}
                  aria-invalid={l.price.trim() !== "" && parsed[i]!.unitMinor === null} />
              </div>
              {lines.length > 1
                ? <button type="button" className="small" aria-label={`Remove line ${i + 1}`} onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))}><X size={18} aria-hidden /></button>
                : <span />}
            </div>
            <div className="sub">
              {rate && (
                <label className="choice"><input type="checkbox" checked={l.taxable} onChange={(e) => set(i, { taxable: e.target.checked })} />Taxable</label>
              )}
              <span className="hint">{parsed[i]!.quantityMilli !== null && parsed[i]!.unitMinor !== null ? money(sums.amounts[i]!) : ""}</span>
            </div>
          </div>
        ))}
        <div className="add-row">
          <button type="button" onClick={() => add("service")}><Plus size={18} aria-hidden />Add a service</button>
          <button type="button" onClick={() => add("product")}><Plus size={18} aria-hidden />Add a product</button>
        </div>
        {rates.length > 0 && (
          <>
            <label htmlFor="rate">Sales tax</label>
            <select id="rate" name="salesTaxRateId" value={rateId} onChange={(e) => setRateId(e.target.value)}>
              <option value="">No sales tax</option>
              {rates.map((r) => <option key={r.id} value={r.id}>{r.label}</option>)}
            </select>
          </>
        )}
        <table className="compare">
          <tbody>
            {rate && <tr><th scope="row">Subtotal</th><td className="num">{money(sums.subtotalMinor)}</td></tr>}
            {rate && <tr><th scope="row">{rate.label}</th><td className="num">{money(sums.taxMinor)}</td></tr>}
            <tr className="sum"><th scope="row">Total</th><td className="num">{money(sums.totalMinor)}</td></tr>
          </tbody>
        </table>
      </section>

      <section className="card">
        <label htmlFor="note">Note to the client (optional)</label>
        <textarea id="note" name="note" maxLength={1000} rows={3} defaultValue={initial.note} placeholder="e.g. Thank you for choosing us. The gallery link follows by email." />
      </section>

      {state.error && <p className="error" role="alert">{state.error}</p>}
      <div className="submit-bar form-actions">
        <button className="primary" type="submit" name="intent" value="issue" disabled={pending}>{pending ? "Saving…" : "Issue invoice"}</button>
        <button type="submit" name="intent" value="draft" disabled={pending}>Save as draft</button>
      </div>
      <p className="hint">Issuing gives it the next number and fixes it. You can send it from the next screen. A draft can still be changed.</p>
    </form>
  );
}
