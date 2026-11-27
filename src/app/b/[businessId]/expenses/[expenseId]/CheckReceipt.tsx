"use client";
import { useActionState } from "react";
import { ScanText } from "lucide-react";
import { checkReceipt, type CheckState } from "./actions";

export function CheckReceipt({ businessId, expenseId, receiptId }: { businessId: string; expenseId: string; receiptId: string }) {
  const [state, action, pending] = useActionState(checkReceipt.bind(null, businessId, expenseId, receiptId), {} as CheckState);
  return (
    <form action={action}>
      <button className="link" type="submit" disabled={pending}>
        <ScanText size={16} aria-hidden />{pending ? "Reading…" : "Check against expense"}
      </button>
      {state.error && <p className="error" role="alert">{state.error}</p>}
    </form>
  );
}
