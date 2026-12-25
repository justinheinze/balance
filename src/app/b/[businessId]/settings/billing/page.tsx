import { notFound, redirect } from "next/navigation";
import { DateTime } from "luxon";
import { IntentLink as Link } from "@/components/IntentLink";
import { PageHeader } from "@/components/ui";
import { billingFor, billingOn, subscriptionPrice, syncCheckout } from "@/lib/billing";
import { usageFor } from "@/lib/limits";
import { businessBasics, requireMembership } from "@/lib/session";
import { manageBilling, subscribe } from "./actions";

// Paying for this copy of two pans: where the business stands, the way to
// subscribe or change the card, and what it has used this month. Owners only,
// and only on a copy whose host charges for it. Shown by the role the person
// holds, so an owner of a read-only business can still get here to pay.
export default async function Billing({ params, searchParams }: {
  params: Promise<{ businessId: string }>; searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { businessId } = await params;
  const q = await searchParams;
  const m = await requireMembership(businessId);
  if (!billingOn() || m.realRole !== "owner") notFound();

  // Back from checkout: record the subscription now, without waiting to be told.
  if (typeof q.session === "string") {
    const ok = await syncCheckout(q.session, businessId).catch(() => false);
    redirect(`/b/${businessId}/settings/billing?${ok ? "subscribed=1" : "pending=1"}`);
  }

  const view = await billingFor(businessId, { fresh: true });
  if (!view) notFound();
  const s = view.standing;
  const [{ timeZone }, price, usage] = await Promise.all([
    businessBasics(m), subscriptionPrice(), usageFor(m.actor, s.kind === "trial" && !s.subscribed),
  ]);
  const day = (d: Date | null) => (d ? DateTime.fromJSDate(d).setZone(timeZone).toFormat("LLL d, yyyy") : null);
  const cost = price ?? "the subscription price";
  const base = `/b/${businessId}`;

  let headline: string;
  let detail: string;
  if (s.kind === "free") {
    headline = "This business is free";
    detail = "Whoever runs this copy of two pans made it free. There is nothing to pay and nothing to set up.";
  } else if (s.kind === "trial" && !s.subscribed) {
    headline = `Free trial: ${s.daysLeft === 1 ? "last day" : `${s.daysLeft} days left`}`;
    detail = `Free until ${day(s.endsOn)}, then ${cost}. Subscribe whenever you like: you keep the rest of your free days, and the first payment is taken when they end.`;
  } else if (s.kind === "trial") {
    headline = "Subscribed";
    detail = `Your free trial runs until ${day(s.endsOn)}. The first payment of ${cost} is taken then.`;
  } else if (s.kind === "paid") {
    headline = "Subscribed";
    detail = s.renewsOn ? `${price ? `${price}. ` : ""}The next payment is on ${day(s.renewsOn)}.` : `${price ?? "The subscription is active"}.`;
  } else if (s.kind === "ending") {
    headline = "The subscription is cancelled";
    detail = `The business stays open${s.endsOn ? ` until ${day(s.endsOn)}` : " until the time already paid for runs out"}, then becomes read-only. Changed your mind? Manage billing turns it back on.`;
  } else if (s.kind === "past_due") {
    headline = "The last payment didn't go through";
    detail = "It will be tried again over the next few days. If it keeps failing, the business becomes read-only until it's paid. Check the card under Manage billing.";
  } else {
    headline = "Read-only";
    detail = s.why === "trial" ? `The free trial has ended. Subscribe for ${cost} to keep recording.`
      : s.why === "canceled" ? `The subscription has ended. Subscribe again for ${cost} to keep recording.`
      : "The last payment didn't go through. Pay it under Manage billing to open the business again.";
  }
  // One subscription at a time: with one on file, the card and the unpaid invoice are fixed where it lives.
  const canSubscribe = s.kind !== "free" && !view.state.subscribed;
  const canManage = view.state.subscribed;
  // One main button: subscribing when there's nothing on file, the fix when a payment failed.
  const manageIsMain = !canSubscribe && (s.kind === "past_due" || s.kind === "ended");

  return (
    <>
      <PageHeader title="Billing" description="Paying for this copy of two pans. Cards are entered on the payment service's own page and never reach two pans." />
      {q.subscribed && <p className="notice ok" role="status">Subscribed. Thank you.</p>}
      {q.pending && <p className="notice" role="status">Thank you. The payment service hasn&apos;t confirmed it yet; open this page again in a minute.</p>}
      {q.problem && <p className="error" role="alert">That didn&apos;t work: the payment service didn&apos;t answer or refused. Nothing was charged. Try again in a minute.</p>}
      <section className="card">
        <h2>{headline}</h2>
        <p>{detail}</p>
        {(canSubscribe || canManage) && (
          <div className="field-row">
            {canSubscribe && <form action={subscribe.bind(null, businessId)}><button className="primary" type="submit">Subscribe{price ? ` for ${price}` : ""}</button></form>}
            {canManage && <form action={manageBilling.bind(null, businessId)}><button className={manageIsMain ? "primary" : undefined} type="submit">Manage billing</button></form>}
          </div>
        )}
        {canManage && <p className="hint">Manage billing opens the payment service&apos;s page: change the card, download past invoices, or cancel.</p>}
      </section>
      <section className="card">
        <h2>What this business has used</h2>
        <table>
          <tbody>
            {usage.map((u) => (
              <tr key={u.label}>
                <td>{u.label}</td>
                <td className="num nowrap">{u.cap ? `${u.used} of ${u.cap}` : u.used}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="hint">Monthly counts start again on the 1st. AI helpers aren&apos;t counted here: they use your own key and the monthly cap you set under <Link href={`${base}/settings/ai`}>AI</Link>.</p>
      </section>
      <section className="card">
        <h2>If you stop paying</h2>
        <p>
          Cancel whenever you like. The business stays open until the time you&apos;ve paid for runs out, then becomes read-only:
          everything stays readable, you can download it all under <Link href={`${base}/export`}>Export</Link>,
          and you can delete it under <Link href={`${base}/settings/data`}>Your data</Link>. Subscribing again opens it up as it was.
        </p>
      </section>
    </>
  );
}
