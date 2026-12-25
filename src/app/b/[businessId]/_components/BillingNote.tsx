import { IntentLink as Link } from "@/components/IntentLink";
import type { Role } from "@/core/roles";
import type { BillingView } from "@/lib/billing";

/**
 * One line about paying for a hosted copy, above the page: a tinted notice
 * when the business is read-only, a plain line when the trial is nearly over
 * or a payment failed. Nothing the rest of the time, and nothing at all on a
 * copy with billing off. Only an owner is offered the way to fix it.
 */
export function BillingNote({ businessId, realRole, billing }: { businessId: string; realRole: Role; billing: BillingView | null }) {
  if (!billing) return null;
  const s = billing.standing;
  const owner = realRole === "owner";
  const href = `/b/${businessId}/settings/billing`;
  if (s.kind === "ended") {
    const why =
      s.why === "trial" ? "The free trial has ended."
      : s.why === "canceled" ? "The subscription has ended."
      : "The last payment didn't go through.";
    return (
      <p className="notice billing-note" role="note">
        <strong>Read-only.</strong> {why} Everything entered so far is still here to read and export.{" "}
        {owner
          ? <Link href={href}>{s.why === "trial" ? "Subscribe to keep recording" : s.why === "canceled" ? "Subscribe again" : "Sort out billing"}</Link>
          : "An owner can open it again under Settings, then Billing."}
      </p>
    );
  }
  if (!owner) return null;
  if (s.kind === "past_due") {
    return (
      <p className="billing-line" role="note">
        <strong>The last payment didn&apos;t go through.</strong> It will be tried again. <Link href={href}>Check the card</Link>
      </p>
    );
  }
  if (s.kind === "trial" && !s.subscribed && s.daysLeft <= 7) {
    return (
      <p className="billing-line" role="note">
        <strong>Free trial:</strong> {s.daysLeft === 1 ? "last day" : `${s.daysLeft} days left`}. <Link href={href}>Subscribe</Link>
      </p>
    );
  }
  return null;
}

/** What the front desk sees while the business is read-only: their screens are all for entering things. */
export function PausedForStaff({ business }: { business: string }) {
  return (
    <section className="card">
      <h1>{business} is read-only for now</h1>
      <p>Nothing can be recorded until an owner sorts out the subscription. Nothing has been lost. Ask an owner to open Settings, then Billing.</p>
    </section>
  );
}
