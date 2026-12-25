// Paying for a hosted copy: the rules, with nothing that touches the network
// or the database, so they can be tested on their own.
//
// Billing is off unless whoever hosts the app sets all three BILLING_STRIPE_*
// values. A copy you host yourself has none of them, so nothing here ever
// limits it. When it is on, each business gets a free trial, then needs a
// subscription; a business with neither is read-only (it can still be read,
// exported and deleted). The database decides that as each transaction opens
// (app.billing_gate, migration 0046); this file is what the app shows around it.

import { createHmac, timingSafeEqual } from "node:crypto";
import { BooksLockedError, READ_ONLY_DIGEST } from "./books-lock";

export interface BillingConfig {
  secretKey: string;
  priceId: string;
  webhookSecret: string;
  /** Days of free use before a subscription is needed. */
  trialDays: number;
  /** Let the processor work out and collect sales tax or VAT on the subscription. */
  tax: boolean;
  promoCodes: boolean;
  /** What to call the price on screen, when the host would rather say it than have it read from the processor. */
  priceLabel: string | null;
}

/** A problem with billing whose message is safe to show. */
export class BillingError extends Error {}

const on = (v: string | undefined) => ["on", "true", "1", "yes"].includes((v ?? "").trim().toLowerCase());
export const DEFAULT_TRIAL_DAYS = 30;

/** The host's billing settings, or null when billing is off. */
export function billingConfig(env: Record<string, string | undefined> = process.env): BillingConfig | null {
  const secretKey = env.BILLING_STRIPE_SECRET_KEY?.trim();
  const priceId = env.BILLING_STRIPE_PRICE_ID?.trim();
  const webhookSecret = env.BILLING_STRIPE_WEBHOOK_SECRET?.trim();
  if (!secretKey || !priceId || !webhookSecret) return null;
  const days = Number((env.BILLING_TRIAL_DAYS ?? "").trim() || DEFAULT_TRIAL_DAYS);
  return {
    secretKey, priceId, webhookSecret,
    trialDays: Number.isInteger(days) && days >= 0 && days <= 365 ? days : DEFAULT_TRIAL_DAYS,
    tax: on(env.BILLING_STRIPE_TAX),
    promoCodes: on(env.BILLING_PROMO_CODES),
    priceLabel: env.BILLING_PRICE_LABEL?.trim() || null,
  };
}

/** Which of the three values are missing when only some are set: a half-finished setup worth a warning. */
export function billingHalfSet(env: Record<string, string | undefined> = process.env): string[] {
  const names = ["BILLING_STRIPE_SECRET_KEY", "BILLING_STRIPE_PRICE_ID", "BILLING_STRIPE_WEBHOOK_SECRET"];
  const missing = names.filter((n) => !env[n]?.trim());
  return missing.length > 0 && missing.length < names.length ? missing : [];
}

export const SUBSCRIPTION_STATUSES = ["trialing", "active", "past_due", "unpaid", "canceled", "incomplete", "incomplete_expired", "paused"] as const;
export type SubscriptionStatus = (typeof SUBSCRIPTION_STATUSES)[number];
/** Paid, or still being collected: the business stays open. The same list as app.billing_rule. */
const LIVE: readonly string[] = ["trialing", "active", "past_due"];

/** What the database knows about a business's billing (app.billing_state). */
export interface BillingState {
  trialEndsAt: Date;
  complimentary: boolean;
  status: SubscriptionStatus | null;
  periodEnd: Date | null;
  cancelAtPeriodEnd: boolean;
  /** A subscription exists that hasn't ended. */
  subscribed: boolean;
  /** The database's own answer to "is it read-only right now?". */
  locked: boolean;
}

export type Standing =
  | { kind: "free" }
  /** In the free trial. `subscribed`: a card is on file and the first payment follows the trial. */
  | { kind: "trial"; daysLeft: number; endsOn: Date; subscribed: boolean }
  | { kind: "paid"; renewsOn: Date | null }
  /** Cancelled, and open until the time already paid for runs out. */
  | { kind: "ending"; endsOn: Date | null }
  | { kind: "past_due" }
  | { kind: "ended"; why: "trial" | "canceled" | "unpaid" | "incomplete" };

const DAY = 86_400_000;
const daysUntil = (end: Date, now: Date) => Math.max(1, Math.ceil((end.getTime() - now.getTime()) / DAY));

/** Where a business stands, in the words the screens use. */
export function standing(s: BillingState, now: Date): Standing {
  if (s.complimentary) return { kind: "free" };
  if (s.status && LIVE.includes(s.status)) {
    if (s.status === "past_due") return { kind: "past_due" };
    if (s.cancelAtPeriodEnd) return { kind: "ending", endsOn: s.periodEnd };
    if (s.status === "trialing") {
      const endsOn = s.periodEnd ?? s.trialEndsAt;
      return { kind: "trial", daysLeft: daysUntil(endsOn, now), endsOn, subscribed: true };
    }
    return { kind: "paid", renewsOn: s.periodEnd };
  }
  if (s.trialEndsAt.getTime() > now.getTime()) return { kind: "trial", daysLeft: daysUntil(s.trialEndsAt, now), endsOn: s.trialEndsAt, subscribed: false };
  if (s.status === "unpaid") return { kind: "ended", why: "unpaid" };
  if (s.status === "incomplete" || s.status === "incomplete_expired") return { kind: "ended", why: "incomplete" };
  if (s.status === "canceled" || s.status === "paused") return { kind: "ended", why: "canceled" };
  return { kind: "ended", why: "trial" };
}

/** True when the standing means nothing can be saved. */
export const isEnded = (s: Standing) => s.kind === "ended";

/**
 * When the first payment should be taken for someone subscribing now, as the
 * processor wants it (seconds), or null to take it straight away. Whoever
 * subscribes early keeps the rest of their free days. The processor won't
 * start a trial that ends within two days, so someone subscribing in their
 * last two days gets a little longer instead of being charged early.
 */
export function checkoutTrialEnd(trialEndsAt: Date, now: Date): number | null {
  if (trialEndsAt.getTime() <= now.getTime()) return null;
  const earliest = now.getTime() + 48 * 3_600_000 + 10 * 60_000;
  return Math.floor(Math.max(trialEndsAt.getTime(), earliest) / 1000);
}

/**
 * Checks that a message really came from the processor: its signature header
 * carries a time and one or more signatures of "<time>.<body>" made with the
 * shared secret. Old messages are refused so a copied one can't be replayed.
 */
export function verifyWebhook(rawBody: string, header: string | null, secret: string, nowMs: number = Date.now(), toleranceSeconds = 300): boolean {
  if (!header || !secret) return false;
  let time: string | undefined;
  const given: string[] = [];
  for (const part of header.split(",")) {
    const at = part.indexOf("=");
    if (at < 0) continue;
    const key = part.slice(0, at).trim(), value = part.slice(at + 1).trim();
    if (key === "t") time = value;
    if (key === "v1") given.push(value);
  }
  if (!time || !/^\d{1,12}$/.test(time) || given.length === 0) return false;
  if (Math.abs(nowMs / 1000 - Number(time)) > toleranceSeconds) return false;
  const expected = createHmac("sha256", secret).update(`${time}.${rawBody}`, "utf8").digest();
  return given.some((sig) => {
    if (!/^[0-9a-f]{64}$/i.test(sig)) return false;
    return timingSafeEqual(Buffer.from(sig, "hex"), expected);
  });
}

/** Signs a body the way the processor does. For tests and for trying a copy locally. */
export function signWebhook(rawBody: string, secret: string, nowMs: number = Date.now()): string {
  const t = Math.floor(nowMs / 1000);
  return `t=${t},v1=${createHmac("sha256", secret).update(`${t}.${rawBody}`, "utf8").digest("hex")}`;
}

/** Turns nested values into the form fields the processor's API takes: a[b][0][c]=1. */
export function formEncode(values: Record<string, unknown>): string {
  const out: string[] = [];
  const walk = (key: string, value: unknown) => {
    if (value === undefined || value === null) return;
    if (Array.isArray(value)) value.forEach((v, i) => walk(`${key}[${i}]`, v));
    else if (typeof value === "object") for (const [k, v] of Object.entries(value as Record<string, unknown>)) walk(`${key}[${k}]`, v);
    else out.push(`${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`);
  };
  for (const [k, v] of Object.entries(values)) walk(k, v);
  return out.join("&");
}

export interface SubscriptionFacts {
  id: string;
  customerId: string | null;
  status: SubscriptionStatus | null;
  /** When the time paid for (or the trial) runs out. */
  periodEnd: Date | null;
  cancelAtPeriodEnd: boolean;
  /** The business it was bought for, as noted on the subscription when checkout opened. */
  businessId: string | null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const seconds = (v: unknown): Date | null => (typeof v === "number" && Number.isFinite(v) && v > 0 ? new Date(v * 1000) : null);
const idOf = (v: unknown): string | null =>
  typeof v === "string" && v ? v : typeof v === "object" && v !== null && typeof (v as { id?: unknown }).id === "string" ? (v as { id: string }).id : null;

/**
 * Reads the few facts two pans keeps from a subscription as the processor
 * describes it. Newer accounts report the period on the subscription's items
 * and older ones on the subscription itself; both are read.
 */
export function subscriptionFacts(sub: unknown): SubscriptionFacts | null {
  if (typeof sub !== "object" || sub === null) return null;
  const s = sub as Record<string, unknown>;
  if (typeof s.id !== "string" || !s.id) return null;
  const status = (SUBSCRIPTION_STATUSES as readonly string[]).includes(s.status as string) ? (s.status as SubscriptionStatus) : null;
  const items = (s.items as { data?: unknown[] } | undefined)?.data ?? [];
  const itemEnds = items.map((i) => seconds((i as Record<string, unknown>)?.current_period_end)).filter((d): d is Date => d !== null);
  const periodEnd = seconds(s.current_period_end) ?? (itemEnds.length ? new Date(Math.max(...itemEnds.map((d) => d.getTime()))) : null);
  const cancelAt = seconds(s.cancel_at);
  const business = (s.metadata as Record<string, unknown> | undefined)?.business_id;
  return {
    id: s.id,
    customerId: idOf(s.customer),
    status,
    periodEnd: (status === "trialing" ? seconds(s.trial_end) : null) ?? cancelAt ?? periodEnd,
    cancelAtPeriodEnd: s.cancel_at_period_end === true || cancelAt !== null,
    businessId: typeof business === "string" && UUID.test(business) ? business : null,
  };
}

/** The subscription a message from the processor is about, and the business if the message names it. */
export function eventSubject(event: unknown): { subscriptionId: string | null; businessId: string | null } {
  const none = { subscriptionId: null, businessId: null };
  if (typeof event !== "object" || event === null) return none;
  const type = (event as { type?: unknown }).type;
  const object = ((event as { data?: { object?: unknown } }).data?.object ?? null) as Record<string, unknown> | null;
  if (typeof type !== "string" || !object) return none;
  const noted = (object.metadata as Record<string, unknown> | undefined)?.business_id;
  const business = (v: unknown) => (typeof v === "string" && UUID.test(v) ? v : null);
  if (type.startsWith("customer.subscription.")) return { subscriptionId: idOf(object.id), businessId: business(noted) };
  if (type === "checkout.session.completed") {
    if (object.mode !== "subscription") return none;
    return { subscriptionId: idOf(object.subscription), businessId: business(object.client_reference_id) ?? business(noted) };
  }
  if (type.startsWith("invoice.")) {
    const parent = (object.parent as { subscription_details?: { subscription?: unknown } } | undefined)?.subscription_details?.subscription;
    return { subscriptionId: idOf(object.subscription) ?? idOf(parent), businessId: null };
  }
  return none;
}

/** "$12.95 a month", from a price as the processor describes it; null when it isn't a plain recurring price. */
export function priceLabel(price: unknown): string | null {
  if (typeof price !== "object" || price === null) return null;
  const p = price as { unit_amount?: unknown; currency?: unknown; recurring?: { interval?: unknown; interval_count?: unknown } | null };
  if (typeof p.unit_amount !== "number" || typeof p.currency !== "string" || !p.recurring || typeof p.recurring.interval !== "string") return null;
  let amount: string;
  try {
    const fmt = new Intl.NumberFormat("en-US", { style: "currency", currency: p.currency.toUpperCase() });
    amount = fmt.format(p.unit_amount / 10 ** (fmt.resolvedOptions().maximumFractionDigits ?? 2));
  } catch {
    return null;
  }
  const n = typeof p.recurring.interval_count === "number" ? p.recurring.interval_count : 1;
  return n === 1 ? `${amount} a ${p.recurring.interval}` : `${amount} every ${n} ${p.recurring.interval}s`;
}

export { READ_ONLY_DIGEST };
export const READ_ONLY_MESSAGE =
  "This business is read-only until its subscription is sorted out, so that wasn't saved. An owner can do that under Settings, then Billing.";
/** SQLSTATE for "cannot execute ... in a read-only transaction". */
export const READ_ONLY_CODE = "25006";

/**
 * Something tried to save to a business that is read-only for billing. It is
 * a kind of locked books, so every place that already shows "the books are
 * locked" to the person shows this message too. Safe to show.
 */
export class ReadOnlyBusinessError extends BooksLockedError {
  digest = READ_ONLY_DIGEST;
  constructor() {
    super(READ_ONLY_MESSAGE);
  }
}

/** Turns the database's refusal to write in a read-only business into a ReadOnlyBusinessError. */
export function asReadOnly(e: unknown): unknown {
  return typeof e === "object" && e !== null && (e as { code?: unknown }).code === READ_ONLY_CODE ? new ReadOnlyBusinessError() : e;
}

/** What a role can do while the business is read-only: whoever reads the books keeps reading them. */
export function readOnlyRole<R extends string>(role: R): R | "accountant" {
  return role === "owner" || role === "bookkeeper" ? "accountant" : role;
}
