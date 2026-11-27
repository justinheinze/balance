"use client";
import { useActionState } from "react";
import { addReceipt, type AttachState } from "./actions";

export function AttachReceipt({ businessId, expenseId, accept }: { businessId: string; expenseId: string; accept: string }) {
  const [state, action, pending] = useActionState(addReceipt.bind(null, businessId, expenseId), { round: 0 } as AttachState);
  return (
    <form action={action} key={state.round}>
      <label htmlFor="receipt">Add a receipt</label>
      <input id="receipt" name="receipt" type="file" accept={accept} required />
      <p className="hint">Photo or PDF, up to 10 MB. Stored privately; only people in this business can open it.</p>
      {state.error && <p className="error" role="alert">{state.error}</p>}
      {state.message && <p className="notice" role="status">{state.message}</p>}
      <button className="primary" type="submit" disabled={pending}>{pending ? "Uploading…" : "Attach receipt"}</button>
    </form>
  );
}
