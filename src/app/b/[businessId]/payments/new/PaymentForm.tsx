"use client";
import { headingTerms } from "@/core/business-types";
import { useMemo, useState, useTransition } from "react";
import { formatMoney, minorDigits, parseAmount } from "@/core/money";
import { repeatLine, type RepeatPayment } from "@/core/payments";
import type { FormOptions } from "@/lib/queries";
import { formatRate, taxAt } from "@/core/sales-tax";
import { Plus, X } from "lucide-react";
import { addEntry, isConnectionError } from "@/lib/offline-queue";
import { splitAmounts } from "./split";
import { recordPayment, type PaymentSubmission, type SubmitResult } from "./actions";

type Line = {
  kind: string; amount: string; practitionerId: string; categoryId: string; taxable: boolean; rateId: string;
  giftCardReference: string; giftCardId: string; packageName: string; packageSessions: string; packageKind: "package" | "membership";
};
type TenderRow = { tender: string; amount: string; cardLastFour: string; giftCardId?: string; remainder?: boolean };

const KIND_LABELS: Record<string, string> = {
  service: "Service", product: "Product", tip: "Tip", sales_tax: "Sales tax", discount: "Discount",
  gift_card_sale: "Gift card sold", package_sale: "Package sold", room_rent: "Room rent",
};
const TENDER_LABELS: Record<string, string> = {
  card: "Card", cash: "Cash", check: "Check", transfer: "Transfer", gift_card: "Gift card", other: "Other",
};

const TAXABLE_KINDS = ["service", "product", "discount"];
/** Kinds the short phone form can't be about: they are extras on a sale, or need more fields. */
const NOT_SHORT = ["tip", "sales_tax", "discount", "gift_card_sale", "package_sale"];


function toMinor(v: string, currency: string): number | null {
  if (!v.trim()) return 0;
  try { return Math.abs(parseAmount(v, currency)); } catch { return null; }
}

export function PaymentForm({ businessId, userId, options, nowLocal, repeats = [] }: { businessId: string; userId: string; options: FormOptions; nowLocal: string; repeats?: RepeatPayment[] }) {
  const { currency, profile } = options;
  const digits = minorDigits(currency);
  const fromMinor = (v: number) => {
    const value = String(Math.abs(v)).padStart(digits + 1, "0");
    return digits ? `${value.slice(0, -digits)}.${value.slice(-digits)}` : value;
  };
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
  // Phones start on the short form; "More options" or anything it can't hold shows the whole one.
  const [full, setFull] = useState(false);
  const [naming, setNaming] = useState(false);
  const [pending, startTransition] = useTransition();

  const lineMinor = lines.map((l) => {
    const v = toMinor(l.amount, currency);
    return v === null ? null : l.kind === "discount" ? -v : v;
  });
  const total = lineMinor.every((v) => v !== null) ? (lineMinor as number[]).reduce((s, v) => s + v, 0) : null;
  const singleTender = tenderRows.length === 1;
  const automatic = tenderRows.at(-1)?.remainder === true;
  const { values: tenderMinor, difference } = splitAmounts(total, tenderRows.map((t) => toMinor(t.amount, currency)), automatic);
  const splitIssue = singleTender ? null
    : difference === null ? "Check the amounts."
    : difference > 0 ? `${formatMoney(difference, currency)} left`
    : difference < 0 ? `${formatMoney(-difference, currency)} over`
    : tenderMinor.includes(0) ? "Enter an amount for each method." : null;

  function splitPayment() {
    const entered = tenderRows.map((row, i) => {
      if (singleTender) return { ...row, amount: "", remainder: false };
      if (row.remainder) return { ...row, amount: fromMinor(tenderMinor[i] ?? 0), remainder: false };
      return row;
    });
    const tender = tenderRows[0]!.tender === "cash" ? "card" : "cash";
    setTenderRows([...entered, { tender, amount: "", cardLastFour: "", remainder: true }]);
    requestAnimationFrame(() => {
      const field = document.getElementById(`tamt-${singleTender ? 0 : tenderRows.length - 1}`) as HTMLInputElement | null;
      field?.closest(".entry-line")?.scrollIntoView({ block: "center" });
      field?.focus({ preventScroll: true });
      field?.select();
    });
  }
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
        const amount = fromMinor(taxAt(base, rate.milliPct));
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
    if (splitIssue) return;
    if (total === null || difference === null) return setMessage({ ok: false, text: "Check the amounts: one isn't a number." });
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
        setNaming(false);
        setFull(false);
        if (window.matchMedia("(max-width: 959px)").matches) window.scrollTo({ top: 0, behavior: "smooth" });
      } else {
        setMessage({ ok: false, text: res.error });
      }
    });
  }

  const incomeCategories = options.categories.filter((c) => c.type === "income" || c.type === "liability");

  const main = lines[0]!;
  // The currency's sign alone, set small before the big amount ("$", "€", "CA$").
  const symbol = formatMoney(0, currency).replace(/[\d.,\s\u00a0]/g, "");
  const tip = lines[1]?.kind === "tip" ? lines[1] : null;
  const firstTender = tenderRows[0]!;
  const short =
    !full && (lines.length === 1 || (lines.length === 2 && tip !== null)) && !NOT_SHORT.includes(main.kind) &&
    !(showTax && main.taxable && rates.length > 0) &&
    !(singleTender && firstTender.tender === "gift_card" && perCard && options.giftCards.length > 0);
  const hasPerson = ["service", "room_rent"].includes(main.kind) && options.practitioners.length > 0;

  function setTip(amount: string) {
    setLines((ls) => {
      if (!amount.trim()) return ls.slice(0, 1);
      if (ls.length === 1) return [...ls, { ...newLine("tip"), amount, practitionerId: ls[0]!.practitionerId }];
      return ls.map((l, j) => (j === 1 ? { ...l, amount } : l));
    });
  }
  const setPerson = (practitionerId: string) => setLines((ls) => ls.map((l) => ({ ...l, practitionerId })));

  /** Fill the form from an earlier payment. Nothing is saved until they press Save. */
  function fill(r: RepeatPayment) {
    const copied = r.lines.filter((l) => kinds.includes(l.kind)).sort((a, b) => Number(a.kind === "tip") - Number(b.kind === "tip"));
    if (copied.length === 0) return;
    setClientId(options.clients.some((c) => c.id === r.clientId) ? r.clientId : "");
    setNewClientName("");
    setNaming(false);
    setLines(copied.map((l) => ({
      ...newLine(l.kind),
      amount: fromMinor(l.amountMinor),
      practitionerId: options.practitioners.some((x) => x.id === l.practitionerId) ? l.practitionerId! : "",
      categoryId: incomeCategories.some((c) => c.id === l.categoryId) ? l.categoryId! : "",
      taxable: l.taxable ?? defaultTaxable(l.kind),
      rateId: rates.some((x) => x.id === l.salesTaxRateId) ? l.salesTaxRateId! : rates[0]?.id ?? "",
    })));
    const paid = r.tenders.filter((t) => tenders.includes(t.tender));
    setTenderRows(paid.length > 1 && copied.length === r.lines.length
      ? paid.map((t) => ({ tender: t.tender, amount: fromMinor(t.amountMinor), cardLastFour: "" }))
      : [{ tender: paid[0]?.tender ?? "card", amount: "", cardLastFour: "" }]);
    setFull(false);
    setMessage({ ok: true, text: `Filled in from ${r.client}'s last payment. Check it, then save.` });
  }

  return (
    <form onChange={() => { if (message && !message.ok) setMessage(null); }} onSubmit={submit} className={short ? "pay-form can-short" : "pay-form"}>
      {/* Phones: the result sits above the amount, where the next payment starts. */}
      {message?.ok && <p className="notice ok phone-shell-only" role="status">{message.text}</p>}
      <section className="pay-short">
        <label htmlFor="s-amt" className="pay-amount-label">Amount</label>
        <div className="pay-amount-wrap">
          <span className="pay-cur" aria-hidden>{symbol}</span>
          <input id="s-amt" className="pay-amount" inputMode="decimal" placeholder="0" autoComplete="off" value={main.amount}
            style={{ width: `${Math.max(1, (main.amount || "0").length) + 0.5}ch`, fontSize: main.amount.length > 8 ? "2.5rem" : main.amount.length > 6 ? "3.25rem" : undefined }}
            onChange={(e) => { setLine(0, { amount: e.target.value }); if (message?.ok) setMessage(null); }} aria-invalid={lineMinor[0] === null} />
        </div>
        <div className="pay-rows">
          <div className="pay-row">
            <label htmlFor="s-client">Client</label>
            <select id="s-client" value={clientId || (naming ? "new" : "")}
              onChange={(e) => { const v = e.target.value; setNaming(v === "new"); setClientId(v === "new" ? "" : v); if (v !== "new") setNewClientName(""); }}>
              <option value="">Walk-in</option>
              <option value="new">Someone new</option>
              {options.clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </div>
          {naming && !clientId && (
            <div className="pay-row">
              <label htmlFor="s-name">Name</label>
              <input id="s-name" value={newClientName} onChange={(e) => setNewClientName(e.target.value)} maxLength={120} autoComplete="off" placeholder="Name only" />
            </div>
          )}
          <div className="pay-row">
            <label htmlFor="s-kind">For</label>
            <select id="s-kind" value={main.kind} onChange={(e) => setKind(0, e.target.value)}>
              {kinds.filter((k) => !["tip", "sales_tax", "discount"].includes(k)).map((k) => <option key={k} value={k}>{k === "room_rent" ? options.terms.rentLabel : KIND_LABELS[k]}</option>)}
            </select>
          </div>
          {hasPerson && (
            <div className="pay-row">
              <label htmlFor="s-who">{main.kind === "room_rent" ? "From" : "With"}</label>
              <select id="s-who" value={main.practitionerId} onChange={(e) => setPerson(e.target.value)}>
                <option value="">{main.kind === "room_rent" ? "Pick who paid" : "Not recorded"}</option>
                {options.practitioners.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
              </select>
            </div>
          )}
          {kinds.includes("tip") && main.kind !== "room_rent" && (
            <div className="pay-row">
              <label htmlFor="s-tip">Tip</label>
              <input id="s-tip" inputMode="decimal" placeholder="None" autoComplete="off" value={tip?.amount ?? ""}
                onChange={(e) => setTip(e.target.value)} aria-invalid={tip !== null && lineMinor[1] === null} />
            </div>
          )}
          {singleTender && (
            <>
              <div className="pay-row">
                <label htmlFor="s-tender">Paid by</label>
                <select id="s-tender" value={firstTender.tender} onChange={(e) => setTender(0, { tender: e.target.value, cardLastFour: "", giftCardId: undefined })}>
                  {tenders.map((k) => <option key={k} value={k}>{TENDER_LABELS[k]}</option>)}
                </select>
              </div>
              <button type="button" className="link split-action" onClick={splitPayment}><Plus size={16} aria-hidden />Split payment</button>
            </>
          )}
          <div className="pay-row">
            <label htmlFor="s-when">When</label>
            <input id="s-when" type="datetime-local" value={occurredLocal} onChange={(e) => setOccurredLocal(e.target.value)} />
          </div>
        </div>
        {tip !== null && total !== null && <p className="day-total"><span>Total</span><span>{formatMoney(total, currency)}</span></p>}
        <p className="pay-more"><button type="button" className="link" onClick={() => setFull(true)}>More options</button></p>
      </section>
      <div className="pay-full">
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
      </div>
      <section className={singleTender ? "card pay-full" : "card split-methods"}>
        <h2>How they paid</h2>
        {!singleTender && automatic && <p className="hint">The last method covers the rest unless you edit it.</p>}
        {tenderRows.map((t, i) => (
          <div className="entry-line" key={i}>
            <div className="row">
              <div>
                <label htmlFor={`tender-${i}`}>Method</label>
                <select id={`tender-${i}`} value={t.tender} onChange={(e) => setTender(i, { tender: e.target.value, cardLastFour: "", giftCardId: undefined })}>
                  {tenders.map((k) => <option key={k} value={k}>{TENDER_LABELS[k]}</option>)}
                </select>
              </div>
              <div>
                <label htmlFor={`tamt-${i}`}>Amount</label>
                <input id={`tamt-${i}`} className="num" inputMode="decimal" disabled={singleTender}
                  value={singleTender || t.remainder ? (tenderMinor[i] == null ? "" : fromMinor(tenderMinor[i])) : t.amount}
                  aria-invalid={!singleTender && tenderMinor[i] === null}
                  onFocus={(e) => { if (t.remainder) e.target.select(); }}
                  onChange={(e) => setTender(i, { amount: e.target.value, remainder: false })} />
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
          <button type="button" onClick={splitPayment}>
            <Plus size={18} aria-hidden />{singleTender ? "Split payment" : "Add method"}
          </button>
        </div>
      </section>
      {repeats.length > 0 && (
        <section className="pay-repeat group phone-shell-only" aria-label="Same as before">
          <h2 className="group-label">Same as before</h2>
          <div className="group-list">
          {repeats.map((r) => (
            <button type="button" className="day-row" key={r.id} onClick={() => fill(r)}>
              <span className="day-main">
                <span className="day-title">{r.client}</span>
                <span className="day-sub"><span className="day-sub-text">{repeatLine(r, (k) => (k === "room_rent" ? options.terms.rentLabel : KIND_LABELS[k] ?? k), (t) => TENDER_LABELS[t] ?? t)}</span></span>
              </span>
              <span className="day-right">{formatMoney(r.grossMinor, currency)}</span>
            </button>
          ))}
          </div>
        </section>
      )}
      {message?.ok && <p className="notice ok wide-shell-only" role="status">{message.text}</p>}
      <div className="submit-bar">
        {message && !message.ok && <p className="error" role="alert">{message.text}</p>}
        {!singleTender && (
          <p className="split-status" role="status">
            <span>Total {total === null ? "—" : formatMoney(total, currency)}</span>
            <strong>{splitIssue ?? "Paid in full"}</strong>
          </p>
        )}
        <button className="primary" type="submit" disabled={pending || !!splitIssue}>{pending ? "Saving…" : "Save payment"}</button>
      </div>
    </form>
  );
}
