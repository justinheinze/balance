"use client";
import { headingTerms } from "@/core/business-types";
import { useMemo, useState, useTransition } from "react";
import { formatMoney, parseAmount } from "@/core/money";
import type { FormOptions } from "@/lib/queries";
import { formatRate, taxAt } from "@/core/sales-tax";
import { Plus, X } from "lucide-react";
import { addEntry, isConnectionError } from "@/lib/offline-queue";
import { recordPayment, type PaymentSubmission, type SubmitResult } from "./actions";

type Line = {
  kind: string; amount: string; practitionerId: string; categoryId: string; taxable: boolean; rateId: string;
  giftCardReference: string; giftCardId: string; packageName: string; packageSessions: string; packageKind: "package" | "membership";
};
type TenderRow = { tender: string; amount: string; cardLastFour: string; giftCardId?: string };

const KIND_LABELS: Record<string, string> = {
  service: "Service", product: "Product", tip: "Tip", sales_tax: "Sales tax", discount: "Discount",
  gift_card_sale: "Gift card sold", package_sale: "Package sold", room_rent: "Room rent",
};
const TENDER_LABELS: Record<string, string> = {
  card: "Card", cash: "Cash", check: "Check", transfer: "Transfer", gift_card: "Gift card", other: "Other",
};

const TAXABLE_KINDS = ["service", "product", "discount"];

function toMinor(v: string, currency: string): number | null {
  if (!v.trim()) return 0;
  try { return Math.abs(parseAmount(v, currency)); } catch { return null; }
}

export function PaymentForm({ businessId, userId, options, nowLocal }: { businessId: string; userId: string; options: FormOptions; nowLocal: string }) {
  const { currency, profile } = options;
  // Features follow onboarding answers; "not sure" (null) keeps them available.
  const rentsRooms = [null, undefined, "room_renters", "mixed"].includes(profile.practitioner_arrangement);
  const kinds = ["service", "product", "tip", "sales_tax", "discount", "gift_card_sale", "package_sale", "room_rent"].filter(
    (k) =>
      !(k === "product" && profile.sells_retail === false) &&
      !(k === "sales_tax" && profile.collects_sales_tax === false) &&
      !(k === "gift_card_sale" && profile.sells_gift_cards === false) &&
      !(k === "package_sale" && profile.sells_packages === false) &&
      !(k === "room_rent" && (!rentsRooms || options.practitioners.length === 0)),
  );
  // Sales tax: the taxable box shows unless onboarding said no sales tax.
  const showTax = profile.collects_sales_tax !== false;
  const rates = options.salesTaxRates;
  const oneRate = rates.length === 1 ? rates[0]! : null;
  const defaultTaxable = (kind: string) =>
    (kind === "product" && (options.taxableDefault === "products" || options.taxableDefault === "both")) ||
    (kind === "service" && (options.taxableDefault === "services" || options.taxableDefault === "both"));
  const newLine = (kind: string): Line => ({ kind, amount: "", practitionerId: "", categoryId: "", taxable: defaultTaxable(kind), rateId: rates[0]?.id ?? "",
    giftCardReference: "", giftCardId: "", packageName: "", packageSessions: "", packageKind: "package" });
  const perCard = options.giftCardTracking === "per_card";
  const tenders = Object.keys(TENDER_LABELS).filter((t) => !(t === "gift_card" && profile.sells_gift_cards === false));

  const [entryId, setEntryId] = useState(() => crypto.randomUUID()); // one per form; a double-tap saves once
  const [occurredLocal, setOccurredLocal] = useState(nowLocal);
  const [clientId, setClientId] = useState("");
  const [newClientName, setNewClientName] = useState("");
  const [lines, setLines] = useState<Line[]>(() => [newLine("service")]);
  const [tenderRows, setTenderRows] = useState<TenderRow[]>([{ tender: "card", amount: "", cardLastFour: "" }]);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, startTransition] = useTransition();

  const lineMinor = lines.map((l) => {
    const v = toMinor(l.amount, currency);
    return v === null ? null : l.kind === "discount" ? -v : v;
  });
  const total = lineMinor.every((v) => v !== null) ? (lineMinor as number[]).reduce((s, v) => s + v, 0) : null;
  const singleTender = tenderRows.length === 1;
  const tenderMinor = singleTender ? [total ?? 0] : tenderRows.map((t) => toMinor(t.amount, currency));
  const tenderTotal = tenderMinor.every((v) => v !== null) ? (tenderMinor as number[]).reduce((s, v) => s + v, 0) : null;
  // Taxable amount per rate (discounts marked taxable reduce it).
  const taxableByRate = useMemo(() => {
    const m = new Map<string, number>();
    lines.forEach((l, i) => {
      if (!l.taxable || !TAXABLE_KINDS.includes(l.kind) || !l.rateId) return;
      m.set(l.rateId, (m.get(l.rateId) ?? 0) + (lineMinor[i] ?? 0));
    });
    return m;
  }, [lines, lineMinor]);
  const taxableBase = [...taxableByRate.values()].reduce((s, v) => s + v, 0);

  const setLine = (i: number, patch: Partial<Line>) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  const setKind = (i: number, kind: string) =>
    setLine(i, { kind, ...(kind !== lines[i]!.kind && TAXABLE_KINDS.includes(kind) ? { taxable: defaultTaxable(kind) } : {}) });
  const setTender = (i: number, patch: Partial<TenderRow>) => setTenderRows((ts) => ts.map((t, j) => (j === i ? { ...t, ...patch } : t)));

  /** One sales tax line per rate used, at taxable amount × rate. Rounds half up to the cent; the lines stay editable. */
  function addSalesTax() {
    setLines((ls) => {
      let out = [...ls];
      for (const [rateId, base] of taxableByRate) {
        const rate = rates.find((r) => r.id === rateId);
        if (!rate || base <= 0) continue;
        const amount = (taxAt(base, rate.milliPct) / 100).toFixed(2);
        const i = out.findIndex((l) => l.kind === "sales_tax" && (l.rateId === rateId || (!l.rateId && rates.length === 1)));
        if (i >= 0) out = out.map((l, j) => (j === i ? { ...l, amount, rateId } : l));
        else out.push({ ...newLine("sales_tax"), amount, rateId, taxable: false });
      }
      return out;
    });
  }

  function submit(e: React.FormEvent) {
    e.preventDefault();
    setMessage(null);
    if (total === null || tenderTotal === null) return setMessage({ ok: false, text: "Check the amounts: one isn't a number." });
    if (total !== tenderTotal) return setMessage({ ok: false, text: `Payment methods total ${formatMoney(tenderTotal, currency)} but the lines total ${formatMoney(total, currency)}.` });
    const badSessions = lines.find((l) => l.kind === "package_sale" && l.packageName.trim() && !/^\d+$/.test(l.packageSessions));
    if (badSessions) return setMessage({ ok: false, text: "Enter how many sessions the package includes." });
    startTransition(async () => {
      const submission: PaymentSubmission = {
        entryId,
        occurredLocal,
        clientId: clientId || undefined,
        newClientName: clientId ? undefined : newClientName,
        lines: lines
          .map((l, i) => {
            const taxable = showTax && TAXABLE_KINDS.includes(l.kind) ? l.taxable : undefined;
            const rated = (l.kind === "sales_tax" || taxable === true) && l.rateId ? l.rateId : undefined;
            return {
              kind: l.kind, amountMinor: lineMinor[i]!, practitionerId: l.practitionerId || undefined, categoryId: l.categoryId || undefined,
              taxable, salesTaxRateId: rated,
              giftCardId: l.kind === "gift_card_sale" && l.giftCardId ? l.giftCardId : undefined,
              giftCardReference: l.kind === "gift_card_sale" && !l.giftCardId && l.giftCardReference.trim() ? l.giftCardReference.trim() : undefined,
              package: l.kind === "package_sale" && l.packageName.trim()
                ? { name: l.packageName.trim(), sessions: Number(l.packageSessions), kind: l.packageKind } : undefined,
            };
          })
          .filter((l) => l.amountMinor !== 0),
        tenders: tenderRows.map((t, i) => ({
          tender: t.tender, amountMinor: tenderMinor[i]!, cardLastFour: t.cardLastFour || undefined,
          giftCardId: t.tender === "gift_card" && t.giftCardId ? t.giftCardId : undefined,
        })),
      };
      // No connection: keep it on this device; it sends itself when the connection is back.
      let res: SubmitResult & { offline?: boolean };
      try {
        res = await recordPayment(businessId, submission);
      } catch (e) {
        if (!isConnectionError(e)) throw e;
        await addEntry({ entryId, kind: "payment", businessId, userId, payload: submission,
          summary: `${formatMoney(total, currency)} payment, ${occurredLocal.slice(5, 10).replace("-", "/")}` });
        res = { ok: true, offline: true };
      }
      if (res.ok) {
        setMessage({ ok: true, text: res.offline
          ? `No connection, so the ${formatMoney(total, currency)} payment is saved on this device. It sends by itself when you're back online.`
          : `Saved ${formatMoney(total, currency)}.` });
        setEntryId(crypto.randomUUID());
        setLines([newLine("service")]);
        setTenderRows([{ tender: "card", amount: "", cardLastFour: "" }]);
        setClientId("");
        setNewClientName("");
      } else {
        setMessage({ ok: false, text: res.error });
      }
    });
  }

  const incomeCategories = options.categories.filter((c) => c.type === "income" || c.type === "liability");

  return (
    <form onSubmit={submit}>
      <section className="card">
        <label htmlFor="when">Date and time</label>
        <input id="when" type="datetime-local" value={occurredLocal} onChange={(e) => setOccurredLocal(e.target.value)} required />
        <label htmlFor="client">Client</label>
        <select id="client" value={clientId} onChange={(e) => setClientId(e.target.value)}>
          <option value="">New client or walk-in</option>
          {options.clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
        {!clientId && (
          <>
            <label htmlFor="newClient">New client's name (optional)</label>
            <input id="newClient" value={newClientName} onChange={(e) => setNewClientName(e.target.value)} maxLength={120} autoComplete="off" />
            <p className="hint">Name only. Don't add health or treatment details.</p>
          </>
        )}
      </section>

      <section className="card">
        <h2>What was paid for</h2>
        {lines.map((l, i) => (
          <div className="entry-line" key={i}>
            <div className="row">
              <div>
                <label htmlFor={`kind-${i}`}>Type</label>
                <select id={`kind-${i}`} value={l.kind} onChange={(e) => setKind(i, e.target.value)}>
                  {kinds.map((k) => <option key={k} value={k}>{k === "room_rent" ? options.terms.rentLabel : KIND_LABELS[k]}</option>)}
                </select>
              </div>
              <div>
                <label htmlFor={`amt-${i}`}>Amount</label>
                <input id={`amt-${i}`} className="num" inputMode="decimal" placeholder="0.00" value={l.amount}
                  onChange={(e) => setLine(i, { amount: e.target.value })} aria-invalid={lineMinor[i] === null} />
              </div>
              <button type="button" className="remove" onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))} disabled={lines.length === 1} aria-label={`Remove line ${i + 1}`}><X size={20} aria-hidden /></button>
            </div>
            <div className="sub">
              <select id={`cat-${i}`} aria-label="Category" value={l.categoryId} onChange={(e) => setLine(i, { categoryId: e.target.value })}>
                <option value="">Default category</option>
                {incomeCategories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
              {(l.kind === "service" || l.kind === "tip" || l.kind === "room_rent") && options.practitioners.length > 0 && (
                <select aria-label={headingTerms(options.terms).Person} value={l.practitionerId} onChange={(e) => setLine(i, { practitionerId: e.target.value })}>
                  <option value="">{l.kind === "room_rent" ? "Who paid the rent" : `${headingTerms(options.terms).Person} (optional)`}</option>
                  {options.practitioners.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
              )}
              {showTax && TAXABLE_KINDS.includes(l.kind) && (
                <label className="choice"><input type="checkbox" checked={l.taxable} onChange={(e) => setLine(i, { taxable: e.target.checked })} /> {l.kind === "discount" ? "Reduces taxable sales" : "Taxable"}</label>
              )}
              {rates.length > 1 && ((showTax && TAXABLE_KINDS.includes(l.kind) && l.taxable) || l.kind === "sales_tax") && (
                <select aria-label={l.kind === "sales_tax" ? "Collected at rate" : "Taxed at rate"} value={l.rateId} onChange={(e) => setLine(i, { rateId: e.target.value })}>
                  {rates.map((r) => <option key={r.id} value={r.id}>{r.name} ({formatRate(r.milliPct)})</option>)}
                </select>
              )}
            </div>
            {l.kind === "gift_card_sale" && (
              <div className="sub">
                {perCard && options.giftCards.length > 0 && (
                  <select aria-label="Gift card" value={l.giftCardId} onChange={(e) => setLine(i, { giftCardId: e.target.value })}>
                    <option value="">A new card</option>
                    {options.giftCards.map((c) => <option key={c.id} value={c.id}>Add to {c.reference}</option>)}
                  </select>
                )}
                {!l.giftCardId && (
                  <input aria-label="Card reference" value={l.giftCardReference} maxLength={30} autoComplete="off"
                    placeholder={perCard ? "Card reference, like GC-104" : "Card reference (optional)"}
                    onChange={(e) => setLine(i, { giftCardReference: e.target.value })} />
                )}
              </div>
            )}
            {l.kind === "package_sale" && (
              <div className="sub">
                <input aria-label="Package name" value={l.packageName} maxLength={80} autoComplete="off" placeholder="Package name, like 5 visits"
                  onChange={(e) => setLine(i, { packageName: e.target.value })} />
                <input aria-label="Sessions included" className="num short" inputMode="numeric" value={l.packageSessions} placeholder="Sessions"
                  onChange={(e) => setLine(i, { packageSessions: e.target.value.replace(/\D/g, "").slice(0, 4) })} />
                <select aria-label="Package or membership" value={l.packageKind} onChange={(e) => setLine(i, { packageKind: e.target.value as Line["packageKind"] })}>
                  <option value="package">Package</option>
                  <option value="membership">Membership</option>
                </select>
              </div>
            )}
          </div>
        ))}
        {lines.some((l) => l.kind === "gift_card_sale") && (
          <p className="hint">Use the code printed on the card, never the full card number.</p>
        )}
        {lines.some((l) => l.kind === "package_sale") && (
          <p className="hint">Name the package and its sessions so they can be used later. Leave the name blank to record the sale only.</p>
        )}
        <div className="add-row">
          <button type="button" onClick={() => setLines((ls) => [...ls, newLine("tip")])}><Plus size={18} aria-hidden />Add line</button>
          {rates.length > 0 && kinds.includes("sales_tax") && (
            <button type="button" onClick={addSalesTax} disabled={taxableBase <= 0}>
              <Plus size={18} aria-hidden />{oneRate ? `Sales tax at ${formatRate(oneRate.milliPct)}` : "Add sales tax"}
            </button>
          )}
        </div>
        <div className="total"><span>Total</span><span>{total === null ? "—" : formatMoney(total, currency)}</span></div>
      </section>

      <section className="card">
        <h2>How they paid</h2>
        {tenderRows.map((t, i) => (
          <div className="entry-line" key={i}>
            <div className="row">
              <div>
                <label htmlFor={`tender-${i}`}>Method</label>
                <select id={`tender-${i}`} value={t.tender} onChange={(e) => setTender(i, { tender: e.target.value })}>
                  {tenders.map((k) => <option key={k} value={k}>{TENDER_LABELS[k]}</option>)}
                </select>
              </div>
              <div>
                <label htmlFor={`tamt-${i}`}>Amount</label>
                <input id={`tamt-${i}`} className="num" inputMode="decimal" disabled={singleTender}
                  value={singleTender ? (total === null ? "" : (total / 100).toFixed(2)) : t.amount}
                  onChange={(e) => setTender(i, { amount: e.target.value })} />
              </div>
              <button type="button" className="remove" onClick={() => setTenderRows((ts) => ts.filter((_, j) => j !== i))} disabled={singleTender} aria-label={`Remove method ${i + 1}`}><X size={20} aria-hidden /></button>
            </div>
            {t.tender === "card" && (
              <div className="sub">
                <label htmlFor={`l4-${i}`} className="inline-label">Card last 4</label>
                <input id={`l4-${i}`} className="num short" inputMode="numeric" maxLength={4} pattern="\d{4}" value={t.cardLastFour}
                  placeholder="Optional" onChange={(e) => setTender(i, { cardLastFour: e.target.value.replace(/\D/g, "").slice(0, 4) })} />
              </div>
            )}
            {t.tender === "gift_card" && perCard && options.giftCards.length > 0 && (
              <div className="sub">
                <select aria-label="Which gift card" value={t.giftCardId ?? ""} onChange={(e) => setTender(i, { giftCardId: e.target.value })}>
                  <option value="">Card not recorded</option>
                  {options.giftCards.map((c) => <option key={c.id} value={c.id}>{c.reference}</option>)}
                </select>
              </div>
            )}
          </div>
        ))}
        {singleTender && <p className="hint">One method pays the whole total. Split it to enter amounts.</p>}
        <div className="add-row">
          <button type="button" onClick={() => setTenderRows((ts) => [...ts.map((x, j) => (ts.length === 1 && j === 0 ? { ...x, amount: total === null ? "" : (total / 100).toFixed(2) } : x)), { tender: "cash", amount: "", cardLastFour: "" }])}>
            <Plus size={18} aria-hidden />Split payment
          </button>
        </div>
      </section>

      {message && <p className={message.ok ? "notice ok" : "error"} role="status">{message.text}</p>}
      <div className="submit-bar">
        <button className="primary" type="submit" disabled={pending}>{pending ? "Saving…" : "Save payment"}</button>
      </div>
    </form>
  );
}
