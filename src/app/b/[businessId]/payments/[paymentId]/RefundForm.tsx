"use client";
import { useActionState } from "react";
import { recordRefund, type RefundState } from "./actions";

export function RefundForm({ businessId, paymentId, entryId, today, minDate, lines, tenders, defaultTender }: {
  businessId: string; paymentId: string; entryId: string; today: string; minDate: string;
  lines: { key: string; label: string; left: string }[];
  tenders: [string, string][]; defaultTender: string;
}) {
  const [state, action, pending] = useActionState(recordRefund.bind(null, businessId, paymentId), { entryId } as RefundState);
  return (
    <>
    {state.message && <p className="notice ok" role="status">{state.message}</p>}
    <details open={state.error ? true : undefined}>
      <summary>Record a refund</summary>
      <form action={action} key={state.entryId}>
        <p className="hint">Enter what was given back on each line. Leave a line blank to keep it.</p>
        {lines.map((l) => (
          <div key={l.key}>
            <label htmlFor={`refund-${l.key}`}>{l.label} <span className="hint">(up to {l.left})</span></label>
            <input id={`refund-${l.key}`} name={`line.${l.key}`} inputMode="decimal" placeholder="0.00" />
          </div>
        ))}
        <label htmlFor="refund-tender">Refunded by</label>
        <select id="refund-tender" name="tender" defaultValue={defaultTender}>
          {tenders.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
        <label htmlFor="refund-date">Date</label>
        <input id="refund-date" name="date" type="date" defaultValue={today} min={minDate} max={today} required />
        {state.error && <p className="error" role="alert">{state.error}</p>}
        <div className="submit-bar"><button className="primary" type="submit" disabled={pending}>{pending ? "Saving…" : "Save refund"}</button></div>
      </form>
    </details>
    </>
  );
}
