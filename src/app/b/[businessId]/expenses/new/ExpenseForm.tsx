"use client";
import { headingTerms } from "@/core/business-types";
import { useActionState, useEffect, useRef, useState, useTransition } from "react";
import type { FormOptions } from "@/lib/queries";
import { fillFromReceipt, recordExpense, type ExpenseState, type ReceiptFill } from "./actions";
import { formatMoney, parseAmount } from "@/core/money";
import { addEntry, formFields, isConnectionError, saveCategories } from "@/lib/offline-queue";
import { Plus, ScanText } from "lucide-react";

export function ExpenseForm({ businessId, userId, options, today, entryId, prefill, canRead = false }: {
  businessId: string; userId: string; options: FormOptions; today: string; entryId: string;
  /** Show "Fill in from the receipt": the receipt helper is on and has a key. */
  canRead?: boolean;
  /** From a link such as the sales tax report's "Record a payment to the state". */
  prefill?: { categoryId?: string; memo?: string; vendorId?: string; amount?: string; date?: string; vendorName?: string;
    /** A receipt that arrived by email: saving the expense attaches it. */
    emailed?: { id: string; label: string } };
}) {
  const [state, action, pending] = useActionState(async (prev: ExpenseState, form: FormData): Promise<ExpenseState> => {
    try {
      return await recordExpense(businessId, prev, form);
    } catch (e) {
      // No connection: keep it (and its receipt) on this device; it sends itself when the connection is back.
      if (!isConnectionError(e)) throw e;
      let total = 0;
      for (let i = 0; i < Number(form.get("lineCount") ?? 1); i++) {
        try { total += Math.abs(parseAmount(String(form.get(`line.${i}.amount`) ?? "").trim() || "0", options.currency)); } catch {}
      }
      const date = String(form.get("incurredOn") ?? "");
      await addEntry({ entryId: prev.entryId, kind: "expense", businessId, userId, payload: formFields(form),
        summary: `${formatMoney(total, options.currency)} expense, ${date.slice(5).replace("-", "/")}` });
      return { entryId: crypto.randomUUID(), ok: true,
        message: `No connection, so the ${formatMoney(total, options.currency)} expense is saved on this device${form.get("receipt") instanceof File && (form.get("receipt") as File).size ? " with its receipt" : ""}. It sends by itself when you're back online.` };
    }
  }, { entryId } as ExpenseState);
  const [lineCount, setLineCount] = useState(1);
  const payees = [...options.vendors, ...options.practitioners];
  const [vendorId, setVendorId] = useState(prefill?.vendorId && payees.some((v) => v.id === prefill.vendorId) ? prefill.vendorId : "");
  const expenseCategories = options.categories.filter((c) => c.type === "expense" || c.type === "asset" || c.type === "equity" || c.type === "liability");
  const prefilled = Boolean(prefill?.categoryId && expenseCategories.some((c) => c.id === prefill.categoryId));
  const formRef = useRef<HTMLFormElement>(null);
  // The offline screen's quick expense offers these categories.
  useEffect(() => {
    saveCategories(businessId, expenseCategories.map((c) => ({ id: c.id, name: c.name }))).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [businessId]);
  const [newVendor, setNewVendor] = useState(prefill?.vendorName ?? "");
  const [hasFile, setHasFile] = useState(false);
  const [fill, setFill] = useState<ReceiptFill | null>(null);
  const [reading, startReading] = useTransition();

  function readReceipt() {
    const formEl = formRef.current;
    const input = formEl?.elements.namedItem("receipt") as HTMLInputElement | null;
    const file = input?.files?.[0];
    if (!formEl || !file) return;
    const data = new FormData();
    data.set("receipt", file);
    startReading(async () => {
      const r = await fillFromReceipt(businessId, data);
      setFill(r);
      if (r.error) return;
      const set = (name: string, value: string | undefined) => {
        const el = formEl.elements.namedItem(name) as HTMLInputElement | null;
        if (el && value) el.value = value;
      };
      set("incurredOn", r.date);
      set("line.0.amount", r.amount);
      if (r.vendorId && payees.some((v) => v.id === r.vendorId)) setVendorId(r.vendorId);
      else if (r.vendor) { setVendorId(""); setNewVendor(r.vendor); }
    });
  }

  return (
    // Keyed by entryId so a successful save resets the form for the next one.
    <form action={action} key={state.entryId} ref={formRef}>
      <input type="hidden" name="lineCount" value={lineCount} />
      {fill?.suggestionId && <input type="hidden" name="suggestionId" value={fill.suggestionId} />}
      {prefill?.emailed && <input type="hidden" name="emailedId" value={prefill.emailed.id} />}
      <section className="card">
        <label htmlFor="date">Date on the receipt</label>
        <input id="date" name="incurredOn" type="date" defaultValue={prefill?.date ?? today} required />
        <label htmlFor="vendor">Vendor</label>
        <select id="vendor" name="vendorId" value={vendorId} onChange={(e) => setVendorId(e.target.value)}>
          <option value="">New vendor</option>
          {options.practitioners.length > 0 ? (
            <>
              <optgroup label="Vendors">{options.vendors.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}</optgroup>
              <optgroup label={headingTerms(options.terms).People}>{options.practitioners.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}</optgroup>
            </>
          ) : options.vendors.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
        </select>
        {!vendorId && (<><label htmlFor="newVendor">Vendor name</label><input id="newVendor" name="newVendor" maxLength={120} value={newVendor} onChange={(e) => setNewVendor(e.target.value)} /></>)}
        <label htmlFor="account">Paid from</label>
        <select id="account" name="accountId">
          <option value="">Not specified</option>
          {options.accounts.map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}
        </select>
        <label htmlFor="memo">Note (optional)</label>
        <input id="memo" name="memo" maxLength={140} placeholder="e.g. March rent" defaultValue={prefill?.memo} />
      </section>

      <section className="card">
        <h2>Amount and category</h2>
        <p className="hint">Split one receipt across categories by adding lines.</p>
        {Array.from({ length: lineCount }, (_, i) => (
          <div className="row wide" key={i}>
            <div>
              <label htmlFor={`cat-${i}`}>Category</label>
              <select id={`cat-${i}`} name={`line.${i}.categoryId`} defaultValue={i === 0 && prefilled ? prefill!.categoryId : ""}>
                <option value="">Decide later</option>
                {expenseCategories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </div>
            <div>
              <label htmlFor={`amt-${i}`}>Amount</label>
              <input id={`amt-${i}`} name={`line.${i}.amount`} inputMode="decimal" placeholder="0.00" required={i === 0} defaultValue={i === 0 ? prefill?.amount : undefined} />
            </div>
            <div>
              <label htmlFor={`use-${i}`}>Business use %</label>
              <input id={`use-${i}`} name={`line.${i}.businessUse`} inputMode="numeric" defaultValue="100" />
            </div>
            <span />
          </div>
        ))}
        <div className="add-row">
          <button type="button" onClick={() => setLineCount((n) => Math.min(n + 1, 20))}><Plus size={18} aria-hidden />Split into another category</button>
        </div>
      </section>

      {prefill?.emailed ? (
        <section className="card">
          <h2>Receipt</h2>
          <p>The receipt that came by email is attached when you save. <a href={`/b/${businessId}/expenses/emailed/${prefill.emailed.id}`} target="_blank" rel="noreferrer">Open {prefill.emailed.label}</a></p>
          <p className="hint">The amount, date and vendor above were read off the email where two pans could find them. Check them against the receipt.</p>
        </section>
      ) : (
        <section className="card">
          <label htmlFor="receipt">Receipt</label>
          <input id="receipt" name="receipt" type="file" accept="image/jpeg,image/png,image/heic,image/webp,application/pdf" capture="environment"
            onChange={(e) => { setHasFile(Boolean(e.target.files?.length)); setFill(null); }} />
          <p className="hint">Photo or PDF, up to 10 MB. Stored privately; only people in this business can open it.</p>
          {canRead && (
            <div className="add-row">
              <button type="button" onClick={readReceipt} disabled={!hasFile || reading}>
                <ScanText size={18} aria-hidden />{reading ? "Reading the receipt…" : "Fill in from the receipt"}
              </button>
            </div>
          )}
          {fill?.error && <p className="error" role="alert">{fill.error}</p>}
          {fill && !fill.error && (
            <p className="notice" role="status">
              Filled in {listWords([fill.amount && "the amount", fill.date && "the date", (fill.vendorId || fill.vendor) && "the vendor"])} from the receipt.
              {fill.unsure && fill.unsure.length > 0 ? ` Check ${fill.unsure.join(" and ")}; two pans wasn't sure.` : " Check them before saving."}
              {fill.sentPhoto && " The photo was sent to read it, as the owner allowed."}
            </p>
          )}
        </section>
      )}

      {state.error && <p className="error" role="alert">{state.error}</p>}
      {state.message && (
        <p className="notice" role="status">
          {state.message}{" "}
          {state.expenseId && <a href={`/b/${businessId}/expenses/${state.expenseId}`}>Open the expense</a>}
        </p>
      )}
      <div className="submit-bar">
        <button className="primary" type="submit" disabled={pending}>{pending ? "Saving…" : "Save expense"}</button>
      </div>
    </form>
  );
}

function listWords(items: (string | false | undefined)[]): string {
  const w = items.filter((x): x is string => Boolean(x));
  return w.length <= 1 ? (w[0] ?? "") : `${w.slice(0, -1).join(", ")} and ${w.at(-1)}`;
}
