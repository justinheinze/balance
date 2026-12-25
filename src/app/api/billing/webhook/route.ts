// What the payment service tells two pans about subscriptions: started,
// renewed, failed, cancelled. Only on a copy whose host charges for it.
//
// A message is believed only if its signature checks out against
// BILLING_STRIPE_WEBHOOK_SECRET. Even then its contents aren't used: it only
// names a subscription, and two pans asks the payment service how that
// subscription stands now. So a message that arrives late, twice or out of
// order changes nothing it shouldn't.
import { SIGNATURE_HEADER } from "@/adapters/billing";
import { eventSubject, verifyWebhook } from "@/core/billing";
import { billing, syncSubscription } from "@/lib/billing";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  if (!billing) return new Response(null, { status: 404 });
  const raw = await req.text();
  if (raw.length > 2_000_000) return new Response(null, { status: 413 });
  if (!verifyWebhook(raw, req.headers.get(SIGNATURE_HEADER), billing.webhookSecret)) return new Response("Signature didn't match.", { status: 400 });
  let event: unknown;
  try {
    event = JSON.parse(raw);
  } catch {
    return new Response(null, { status: 400 });
  }
  const { subscriptionId, businessId } = eventSubject(event);
  if (subscriptionId) {
    try {
      await syncSubscription(subscriptionId, businessId);
    } catch (e) {
      // Anything but a 2xx and the payment service sends it again later.
      console.error("[twopans] billing: couldn't record a subscription:", (e as Error).message);
      return new Response(null, { status: 500 });
    }
  }
  return Response.json({ received: true });
}
