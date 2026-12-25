// The payment service a hosted copy takes subscriptions through: Stripe.
// Everything that knows its name, its addresses or the shape of what it
// sends lives here; the rest of the app (src/core/billing.ts for the rules,
// src/lib/billing.ts for the work) talks about "the payment service" and
// would not change if this file were written for another one.
//
// It is called with fetch and nothing else: a hosted checkout page to
// subscribe, the service's own portal to change the card or cancel, and a
// few questions about a subscription. Card numbers never reach this app.
import { BillingError, formEncode, type BillingConfig } from "@/core/billing";

// BILLING_STRIPE_API_BASE points these calls at a stand-in, for trying billing without an account.
const API = (process.env.BILLING_STRIPE_API_BASE?.trim() || "https://api.stripe.com/v1").replace(/\/$/, "");

/** The request header that carries a message's signature (checked by verifyWebhook in src/core/billing.ts). */
export const SIGNATURE_HEADER = "stripe-signature";
/** What the service's own ids look like, so nothing else is ever put in an address sent to it. */
export const SUBSCRIPTION_ID = /^sub_[A-Za-z0-9]{1,200}$/;
export const CHECKOUT_ID = /^cs_[A-Za-z0-9_]{1,200}$/;

type Settings = Pick<BillingConfig, "secretKey" | "priceId" | "promoCodes" | "tax">;

/** One call. Throws BillingError with a plain message; the details go to the server's log. */
async function call<T = Record<string, unknown>>(s: Settings, method: "GET" | "POST" | "DELETE", path: string, values?: Record<string, unknown>, idempotencyKey?: string): Promise<T> {
  const query = method === "GET" && values ? `?${formEncode(values)}` : "";
  let res: Response;
  try {
    res = await fetch(`${API}${path}${query}`, {
      method,
      headers: {
        Authorization: `Bearer ${s.secretKey}`,
        ...(method === "GET" ? {} : { "Content-Type": "application/x-www-form-urlencoded" }),
        ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}),
      },
      body: method === "GET" ? undefined : formEncode(values ?? {}),
      cache: "no-store",
      signal: AbortSignal.timeout(20_000),
    });
  } catch (e) {
    console.error(`[twopans] billing: ${method} ${path} didn't reach the payment service:`, (e as Error).message);
    throw new BillingError("The payment service didn't answer. Try again in a minute.");
  }
  const body = (await res.json().catch(() => null)) as (T & { error?: { message?: string; type?: string; code?: string } }) | null;
  if (!res.ok || !body) {
    console.error(`[twopans] billing: ${method} ${path} answered ${res.status}:`, body?.error?.type, body?.error?.code, body?.error?.message);
    throw new BillingError("The payment service refused that. Try again; if it keeps happening, write to support.");
  }
  return body;
}

/** A subscription as it stands now, for subscriptionFacts (src/core/billing.ts) to read. */
export function readSubscription(s: Settings, subscriptionId: string): Promise<unknown> {
  return call(s, "GET", `/subscriptions/${subscriptionId}`);
}

/** Ends a subscription now. */
export async function endSubscription(s: Settings, subscriptionId: string): Promise<void> {
  await call(s, "DELETE", `/subscriptions/${subscriptionId}`);
}

/** The price a subscription is sold at, for priceLabel (src/core/billing.ts) to read. */
export function readPrice(s: Settings): Promise<unknown> {
  return call(s, "GET", `/prices/${s.priceId}`);
}

/** A finished checkout: which business it was opened for, and the subscription it made. */
export async function readCheckout(s: Settings, checkoutId: string): Promise<{ businessId: string | null; subscriptionId: string | null }> {
  const c = await call<{ client_reference_id?: string | null; subscription?: string | { id: string } | null; mode?: string }>(s, "GET", `/checkout/sessions/${checkoutId}`);
  const sub = typeof c.subscription === "string" ? c.subscription : c.subscription?.id;
  return { businessId: c.client_reference_id ?? null, subscriptionId: c.mode === "subscription" ? sub ?? null : null };
}

/** Makes the business a customer of the payment service and returns its customer number. Asking twice makes one. */
export async function createCustomer(s: Settings, who: { businessId: string; businessName: string; email: string | undefined }): Promise<string> {
  const customer = await call<{ id: string }>(s, "POST", "/customers", {
    email: who.email, name: who.businessName, metadata: { business_id: who.businessId },
  }, `balance-customer-${who.businessId}`);
  return customer.id;
}

/**
 * Opens a checkout page for the subscription and returns its address.
 * `trialEnd` (seconds since 1970) is when the first payment is taken; without
 * it, payment is taken at once. `back` is where the owner returns to; the
 * checkout's own id is added to it as `?session=` when they finish.
 */
export async function openCheckout(s: Settings, o: { customerId: string; businessId: string; back: string; trialEnd: number | null }): Promise<string | null> {
  const session = await call<{ url?: string }>(s, "POST", "/checkout/sessions", {
    mode: "subscription",
    customer: o.customerId,
    client_reference_id: o.businessId,
    line_items: [{ price: s.priceId, quantity: 1 }],
    success_url: `${o.back}?session={CHECKOUT_SESSION_ID}`,
    cancel_url: o.back,
    metadata: { business_id: o.businessId },
    subscription_data: { metadata: { business_id: o.businessId }, ...(o.trialEnd ? { trial_end: o.trialEnd } : {}) },
    ...(s.promoCodes ? { allow_promotion_codes: true } : {}),
    ...(s.tax ? { automatic_tax: { enabled: true }, customer_update: { address: "auto", name: "auto" }, billing_address_collection: "required" } : {}),
  });
  return session.url ?? null;
}

/** Opens the service's own page for changing the card, seeing invoices and cancelling, and returns its address. */
export async function openPortal(s: Settings, o: { customerId: string; returnTo: string }): Promise<string | null> {
  const session = await call<{ url?: string }>(s, "POST", "/billing_portal/sessions", { customer: o.customerId, return_url: o.returnTo });
  return session.url ?? null;
}
