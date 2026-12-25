"use client";
import { useActionState } from "react";
import type { InvoiceSettings } from "@/core/invoices";
import type { SettingsState } from "../actions";

export function SettingsForm({ action, s, emailOn }: { action: (p: SettingsState, f: FormData) => Promise<SettingsState>; s: InvoiceSettings; emailOn: boolean }) {
  const [state, formAction, pending] = useActionState(action, {});
  return (
    <form action={formAction}>
      <section className="card">
        <h2>On every invoice</h2>
        <label htmlFor="fromDetails">Your details</label>
        <textarea id="fromDetails" name="fromDetails" rows={4} maxLength={500} defaultValue={s.fromDetails ?? ""} placeholder={"Street address\nCity, State ZIP\nPhone or website"} />
        <p className="hint">Printed under the business name.</p>
        <label htmlFor="paymentInstructions">How to pay</label>
        <textarea id="paymentInstructions" name="paymentInstructions" rows={4} maxLength={1000} defaultValue={s.paymentInstructions ?? ""}
          placeholder={"e.g. Bank transfer or a payment app to hello@example.com\nChecks payable to Example LLC"} />
        <p className="hint">Shown to the client on the invoice and in the email. Don&apos;t put full account numbers here.</p>
        {emailOn && (
          <>
            <label htmlFor="replyTo">Client replies go to</label>
            <input id="replyTo" name="replyTo" type="email" maxLength={200} defaultValue={s.replyTo ?? ""} placeholder="you@example.com" />
            <p className="hint">Invoice emails come from two pans under your business name. A client who replies reaches this address.</p>
          </>
        )}
      </section>
      <section className="card">
        <h2>Numbers and due dates</h2>
        <div className="row wide">
          <div><label htmlFor="numberPrefix">Before the number</label><input id="numberPrefix" name="numberPrefix" maxLength={10} defaultValue={s.numberPrefix} pattern="[A-Za-z0-9-]{0,10}" /></div>
          <div><label htmlFor="nextNumber">Next number</label><input id="nextNumber" name="nextNumber" inputMode="numeric" defaultValue={s.nextNumber} /></div>
          <div><label htmlFor="dueDays">Days to pay</label><input id="dueDays" name="dueDays" inputMode="numeric" defaultValue={s.dueDays} /></div>
          <span />
        </div>
        <p className="hint">Coming from another program? Set the next number to carry on where it left off.</p>
      </section>
      {state.error && <p className="error" role="alert">{state.error}</p>}
      {state.saved && <p className="notice" role="status">Saved.</p>}
      <div className="submit-bar"><button className="primary" type="submit" disabled={pending}>{pending ? "Saving…" : "Save"}</button></div>
    </form>
  );
}
