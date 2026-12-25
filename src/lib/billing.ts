import "server-only";
import {
  CHECKOUT_ID, SUBSCRIPTION_ID, createCustomer, endSubscription, openCheckout, openPortal, readCheckout, readPrice, readSubscription,
} from "@/adapters/billing";
import {
  BillingError, billingConfig, billingHalfSet, checkoutTrialEnd, priceLabel, standing, subscriptionFacts,
  type BillingState, type Standing, type SubscriptionStatus,
} from "@/core/billing";
import { ledger, pool } from "./db";

// Billing for a hosted copy: a hosted checkout page to subscribe, the payment
// service's own portal to change the card or cancel, and a message from it
// that tells two pans what happened. Card numbers never reach this app. The
// payment service itself is in src/adapters/billing; nothing here names it.
//
// Off unless BILLING_STRIPE_SECRET_KEY, BILLING_STRIPE_PRICE_ID and
// BILLING_STRIPE_WEBHOOK_SECRET are all set. See src/core/billing.ts for the
// rules and docs/setup/billing.md for setting it up.

export const billing = billingConfig();
export const billingOn = () => billing !== null;
export { BillingError };

const half = billingHalfSet();
if (half.length) console.warn(`[twopans] Billing is off: ${half.join(", ")} ${half.length === 1 ? "is" : "are"} not set. Set all three to turn it on.`);

const NOT_SET_UP = "Billing isn't set up on this copy of two pans.";

// ---------------------------------------------------------------------------
// Where a business stands
// ---------------------------------------------------------------------------

export interface BillingView {
  state: BillingState;
  standing: Standing;
  /** Nothing can be saved: the trial is over and nothing is paid. */
  locked: boolean;
}

// What the database last said about each business, kept on this server for a
// few seconds so a screen's many transactions ask once. The database decides
// what may be saved on every transaction regardless (app.billing_gate); this
// only decides what the screens offer, so being a few seconds behind is harmless.
const FRESH_MS = 15_000;
const seen = ((globalThis as unknown as { twopansBilling?: Map<string, { at: number; state: BillingState }> }).twopansBilling ??= new Map());

function stateFrom(r: Record<string, unknown>): BillingState {
  return {
    trialEndsAt: r.trial_ends_at as Date,
    complimentary: r.complimentary === true,
    status: (r.status as SubscriptionStatus | null) ?? null,
    periodEnd: (r.current_period_end as Date | null) ?? null,
    cancelAtPeriodEnd: r.cancel_at_period_end === true,
    subscribed: r.subscribed === true,
    locked: r.locked === true,
  };
}

/** Where a business stands, or null when billing is off. Starts its trial the first time it's asked. */
export async function billingFor(businessId: string, opts: { fresh?: boolean } = {}): Promise<BillingView | null> {
  if (!billing) return null;
  const now = Date.now();
  let hit = seen.get(businessId);
  if (!hit || opts.fresh || now - hit.at > FRESH_MS) {
    const row = (await pool.query("SELECT * FROM app.billing_state($1, $2)", [businessId, billing.trialDays])).rows[0];
    if (!row) return null;
    hit = { at: now, state: stateFrom(row) };
    seen.set(businessId, hit);
    if (seen.size > 5000) for (const [k, v] of seen) if (now - v.at > FRESH_MS) seen.delete(k);
  }
  const s = standing(hit.state, new Date(now));
  // The trial can run out between two looks at the database; the clock settles it.
  return { state: hit.state, standing: s, locked: hit.state.locked || s.kind === "ended" };
}

/** True when nothing may be saved to the business right now. Always false with billing off. */
export async function billingLocked(businessId: string): Promise<boolean> {
  if (!billing) return false;
  return (await pool.query("SELECT app.billing_locked($1) AS locked", [businessId])).rows[0]?.locked === true;
}

function forget(businessId: string) {
  seen.delete(businessId);
}

/** Makes a business free for good, or takes that back. Only the operator's page calls this. */
export async function setComplimentary(businessId: string, free: boolean): Promise<void> {
  if (!billing) return;
  await pool.query("SELECT app.billing_set_complimentary($1, $2, $3)", [businessId, free, billing.trialDays]);
  forget(businessId);
}

// ---------------------------------------------------------------------------
// What the payment service said
// ---------------------------------------------------------------------------

/**
 * Asks the payment service for a subscription as it stands now and records it. Always the
 * current state, never what a message said, so messages that arrive late or
 * twice do no harm. Returns the business it belongs to, or null if none could be found.
 */
export async function syncSubscription(subscriptionId: string, hintBusinessId: string | null = null): Promise<string | null> {
  if (!billing) return null;
  if (!SUBSCRIPTION_ID.test(subscriptionId)) return null;
  const facts = subscriptionFacts(await readSubscription(billing, subscriptionId));
  if (!facts) return null;
  const businessId = facts.businessId ?? hintBusinessId
    ?? ((await pool.query("SELECT app.billing_find($1, $2) AS b", [facts.customerId, facts.id])).rows[0]?.b as string | null);
  if (!businessId) {
    console.warn("[twopans] billing: a subscription arrived that no business claims:", facts.id);
    return null;
  }
  await pool.query("SELECT app.billing_record($1, $2, $3, $4, $5, $6, $7)", [
    businessId, facts.customerId, facts.id, facts.status, facts.periodEnd, facts.cancelAtPeriodEnd, billing.trialDays,
  ]);
  forget(businessId);
  return businessId;
}

/** After checkout sends the owner back: record the subscription now, without waiting for the payment service's message. */
export async function syncCheckout(sessionId: string, businessId: string): Promise<boolean> {
  if (!billing || !CHECKOUT_ID.test(sessionId)) return false;
  const checkout = await readCheckout(billing, sessionId);
  // The checkout must have been opened for this business: its number alone proves nothing.
  if (checkout.businessId !== businessId || !checkout.subscriptionId) return false;
  return (await syncSubscription(checkout.subscriptionId, businessId)) === businessId;
}

/**
 * Subscriptions whose paid time ran out hours ago with no word from the payment service:
 * asks about each. A safety net for a message that never arrived; the daily job runs it.
 */
export async function reconcileBilling(): Promise<{ checked: number; failed: number }> {
  if (!billing) return { checked: 0, failed: 0 };
  const { rows } = await pool.query("SELECT * FROM app.billing_overdue()");
  let failed = 0;
  for (const r of rows) {
    try {
      await syncSubscription(r.subscription_id as string, r.business_id as string);
    } catch {
      failed++;
    }
  }
  return { checked: rows.length, failed };
}

// ---------------------------------------------------------------------------
// What an owner does
// ---------------------------------------------------------------------------

interface Owner { userId: string; businessId: string }

async function account(owner: Owner): Promise<{ customerId: string | null; subscriptionId: string | null; status: string | null }> {
  // Asked as the owner: the database refuses anyone else (app.billing_account).
  const r = (await ledger.ask(owner, [{ text: "SELECT * FROM app.billing_account($1)", values: [owner.businessId] }]))[0]!.rows[0];
  return { customerId: r?.customer_id ?? null, subscriptionId: r?.subscription_id ?? null, status: r?.status ?? null };
}

const LIVE = ["trialing", "active", "past_due"];

/**
 * The address of the checkout page for this business, or of the billing
 * portal when it already has a subscription (so nobody pays twice).
 */
export async function checkoutUrl(owner: Owner, business: { name: string }, origin: string): Promise<string> {
  if (!billing) throw new BillingError(NOT_SET_UP);
  const view = await billingFor(owner.businessId, { fresh: true });
  if (!view) throw new BillingError("That business wasn't found.");
  if (view.state.complimentary) throw new BillingError("This business is free; there is nothing to pay.");
  const acct = await account(owner);
  if (acct.subscriptionId && acct.status && LIVE.includes(acct.status)) return portalUrl(owner, origin);

  let customerId = acct.customerId;
  if (!customerId) {
    const email = (await pool.query("SELECT email FROM auth.users WHERE id = $1", [owner.userId])).rows[0]?.email as string | undefined;
    customerId = await createCustomer(billing, { businessId: owner.businessId, businessName: business.name, email });
    await pool.query("SELECT app.billing_record($1, $2, NULL, NULL, NULL, NULL, $3)", [owner.businessId, customerId, billing.trialDays]);
  }
  const back = `${origin}/b/${owner.businessId}/settings/billing`;
  const trialEnd = checkoutTrialEnd(view.state.trialEndsAt, new Date());
  const url = await openCheckout(billing, { customerId, businessId: owner.businessId, back, trialEnd });
  if (!url) throw new BillingError("The payment service didn't open a checkout page. Try again.");
  return url;
}

/** The address of the payment service's own page for this business: change the card, see invoices, cancel. */
export async function portalUrl(owner: Owner, origin: string): Promise<string> {
  if (!billing) throw new BillingError(NOT_SET_UP);
  const acct = await account(owner);
  if (!acct.customerId) throw new BillingError("There is nothing to manage yet: this business hasn't subscribed.");
  const url = await openPortal(billing, { customerId: acct.customerId, returnTo: `${origin}/b/${owner.businessId}/settings/billing` });
  if (!url) throw new BillingError("The payment service didn't open the billing page. Try again.");
  return url;
}

/**
 * Ends a business's subscription now, before the business is deleted, so
 * nobody keeps paying for books that are gone. Does nothing when there is none.
 */
export async function cancelSubscription(owner: Owner): Promise<void> {
  if (!billing) return;
  const acct = await account(owner);
  if (!acct.subscriptionId || !acct.status || ["canceled", "incomplete_expired"].includes(acct.status)) return;
  if (!SUBSCRIPTION_ID.test(acct.subscriptionId)) return;
  await endSubscription(billing, acct.subscriptionId);
  await syncSubscription(acct.subscriptionId, owner.businessId).catch(() => {});
}

let knownPrice: { at: number; label: string | null } | undefined;
/** What the subscription costs, in words: the host's own wording, or read from the payment service and kept for an hour. */
export async function subscriptionPrice(): Promise<string | null> {
  if (!billing) return null;
  if (billing.priceLabel) return billing.priceLabel;
  if (knownPrice && Date.now() - knownPrice.at < 3_600_000) return knownPrice.label;
  const label = await readPrice(billing).then(priceLabel, () => null);
  if (label) knownPrice = { at: Date.now(), label };
  return label;
}
