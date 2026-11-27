"use client";
import { useActionState, useState } from "react";
import type { FormOptions } from "@/lib/queries";
import { recordExpense, type ExpenseState } from "./actions";
import { Plus } from "lucide-react";

export function ExpenseForm({ businessId, options, today, entryId, prefill }: {
  businessId: string; options: FormOptions; today: string; entryId: string;
  /** From a link such as the sales tax report's "Record a payment to the state". */
  prefill?: { categoryId?: string; memo?: string; vendorId?: string };
}) {
  const [state, action, pending] = useActionState(recordExpense.bind(null, businessId), { entryId } as ExpenseState);
  const [lineCount, setLineCount] = useState(1);
  const payees = [...options.vendors, ...options.practitioners];
  const [vendorId, setVendorId] = useState(prefill?.vendorId && payees.some((v) => v.id === prefill.vendorId) ? prefill.vendorId : "");
  const expenseCategories = options.categories.filter((c) => c.type === "expense" || c.type === "asset" || c.type === "equity" || c.type === "liability");
  const prefilled = Boolean(prefill?.categoryId && expenseCategories.some((c) => c.id === prefill.categoryId));

  return (
    // Keyed by entryId so a successful save resets the form for the next one.
    <form action={action} key={state.entryId}>
      <input type="hidden" name="lineCount" value={lineCount} />
      <section className="card">
        <label htmlFor="date">Date on the receipt</label>
        <input id="date" name="incurredOn" type="date" defaultValue={today} required />
        <label htmlFor="vendor">Vendor</label>
        <select id="vendor" name="vendorId" value={vendorId} onChange={(e) => setVendorId(e.target.value)}>
          <option value="">New vendor</option>
          {options.practitioners.length > 0 ? (
            <>
              <optgroup label="Vendors">{options.vendors.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}</optgroup>
              <optgroup label="Practitioners">{options.practitioners.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}</optgroup>
            </>
          ) : options.vendors.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
        </select>
        {!vendorId && (<><label htmlFor="newVendor">Vendor name</label><input id="newVendor" name="newVendor" maxLength={120} /></>)}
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
              <input id={`amt-${i}`} name={`line.${i}.amount`} inputMode="decimal" placeholder="0.00" required={i === 0} />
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

      <section className="card">
        <label htmlFor="receipt">Receipt</label>
        <input id="receipt" name="receipt" type="file" accept="image/jpeg,image/png,image/heic,image/webp,application/pdf" capture="environment" />
        <p className="hint">Photo or PDF, up to 10 MB. Stored privately; only people in this business can open it.</p>
      </section>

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
