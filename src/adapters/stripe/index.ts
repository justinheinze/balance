// Card processor adapter (Stripe): payments, refunds, fees and payouts, read
// with a restricted API key the owner makes (no sign-in page, no server keys).
//
// sync() reads balance transactions since the cursor (a week of overlap, so
// late refunds and payout status changes are picked up) and stores one raw
// event per charge, refund or other balance movement. It reads payouts the
// same way, each with the balance transactions it paid out, so every payout
// lists what it contains and ties to the cent. Safe to run twice: unchanged
// objects make identical raw events, which the store ignores.
//
// When the key may also read Checkout Sessions, Invoices and Products, each
// charge gains the product it was for (so it lands in an app's profit and
// loss) and the sales tax Stripe added to it (so the tax is held apart from
// the sale). A key without that access still works; its sales stay whole.
//
// Only what the books need is kept: ids, amounts, dates, card brand and last
// four. Never customer names, emails or addresses.

import { createHash } from "node:crypto";
import { z } from "zod";
import type { Adapter, BusinessContext, Connection, RawEvent, RawEventInput } from "@/core/adapter";
import { AdapterInputError, NeedsReauthError } from "@/core/adapter";
import { normalizeMovement, normalizePayout, Movement, Payout, type PayoutItem } from "./normalize";

const SOURCE = "stripe";
export const API_BASE = "https://api.stripe.com";
const LOOKBACK_DAYS = 7;
const DAY = 86_400;
const MAX_PAGES = 200;

const Credentials = z.object({ apiKey: z.string().min(1) });
// taxFrom: charges created since then were stored with their sales tax line,
// so a refund of one can be split the same way.
const Cursor = z.object({ since: z.number().int(), taxFrom: z.number().int().optional() });
const Settings = z.object({ currency: z.string().regex(/^[A-Z]{3}$/), businessType: z.string().optional() });

export interface StripeDeps {
  fetch: typeof fetch;
  now?: () => Date;
}

/* eslint-disable @typescript-eslint/no-explicit-any */
class StripeClient {
  constructor(private f: typeof fetch, private key: string) {}

  async get<T>(path: string, params: Record<string, string | string[]> = {}): Promise<T> {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) for (const x of [v].flat()) q.append(k, x);
    const res = await this.f(`${API_BASE}${path}${q.size ? `?${q}` : ""}`, { headers: { authorization: `Bearer ${this.key}` } });
    if (res.status === 401) throw new NeedsReauthError("Stripe didn't accept this key.");
    if (res.status === 403)
      throw new AdapterInputError("This key can't read everything two pans needs. Give it Read access to Balance, Charges, Refunds and Payouts.");
    if (!res.ok) throw new Error(`Stripe answered ${res.status}. Try again later.`);
    return (await res.json()) as T;
  }

  /** As list(), but a key that may not read this resource gives null instead of failing the sync. */
  async all(path: string, params: Record<string, string | string[]>): Promise<any[] | null> {
    const out: any[] = [];
    try {
      for await (const x of this.list(path, params)) out.push(x);
    } catch (e) {
      // Extra detail is never worth failing the sync for; a key Stripe refuses still is.
      if (e instanceof NeedsReauthError) throw e;
      return null;
    }
    return out;
  }

  async *list(path: string, params: Record<string, string | string[]>): AsyncGenerator<any> {
    let after: string | undefined;
    for (let page = 0; page < MAX_PAGES; page++) {
      const res = await this.get<{ data: any[]; has_more: boolean }>(path, { ...params, limit: "100", ...(after ? { starting_after: after } : {}) });
      yield* res.data;
      if (!res.has_more || res.data.length === 0) return;
      after = res.data[res.data.length - 1].id;
    }
    throw new Error("Stripe sent more pages than expected. Try again later.");
  }
}

const idOf = (x: unknown): string | undefined => (typeof x === "string" ? x : typeof (x as any)?.id === "string" ? (x as any).id : undefined);

/** What a payment was for, from its checkout session or invoice. Amounts are in the customer's currency. */
interface Sold { total: number; tax: number; invoice: boolean; product?: { key: string; title: string }; region?: string; termMonths?: number }

/** How many months an invoice's main line pays for, when it's more than one (a yearly plan is 12). */
function termOf(lines: any[] | undefined): number | undefined {
  if (!Array.isArray(lines) || lines.length === 0) return undefined;
  const top = [...lines].sort((a, b) => (Number(b.amount) || 0) - (Number(a.amount) || 0))[0];
  const [start, end] = [Number(top?.period?.start), Number(top?.period?.end)];
  if (!(end > start)) return undefined;
  const months = Math.round((end - start) / (30.44 * DAY));
  return months >= 2 && months <= 60 ? months : undefined;
}

/** Where the customer was, from an address: "US-TX", "CA-ON", or just the country. */
function regionOf(address: any): string | undefined {
  const country = String(address?.country ?? "").toUpperCase();
  if (!/^[A-Z]{2}$/.test(country)) return undefined;
  const state = String(address?.state ?? "").toUpperCase().replace(/^[A-Z]{2}-/, "");
  return (country === "US" || country === "CA") && /^[A-Z]{2}$/.test(state) ? `${country}-${state}` : country;
}

const sum = (xs: any[] | undefined, f: (x: any) => number) => (Array.isArray(xs) ? xs.reduce((t, x) => t + (Number(f(x)) || 0), 0) : 0);

/** The line that makes up most of a sale names its product. */
function mainProduct(lines: any[] | undefined, productOf: (l: any) => unknown, names: Map<string, string>): Sold["product"] {
  if (!Array.isArray(lines) || lines.length === 0) return undefined;
  const top = [...lines].sort((a, b) => (Number(b.amount_total ?? b.amount) || 0) - (Number(a.amount_total ?? a.amount) || 0))[0];
  const key = idOf(productOf(top));
  if (!key) return undefined;
  const title = names.get(key) ?? (typeof top.description === "string" && top.description.trim() ? top.description.trim() : key);
  return { key: key.slice(0, 200), title: title.slice(0, 200) };
}

/**
 * Checkout sessions and paid invoices since `begin`, by payment intent. Field
 * names differ between API versions, so both spellings are read.
 */
async function soldByIntent(api: StripeClient, begin: number): Promise<{ sold: Map<string, Sold>; readable: boolean }> {
  const out = new Map<string, Sold>();
  const since = { "created[gte]": String(begin - 35 * DAY) };
  const names = new Map<string, string>();
  for (const p of (await api.all("/v1/products", {})) ?? []) if (typeof p.name === "string") names.set(p.id, p.name);

  const sessions = await api.all("/v1/checkout/sessions", { ...since, status: "complete", "expand[]": "data.line_items" });
  const invoices = await api.all("/v1/invoices", { ...since, status: "paid", "expand[]": "data.payments" });
  for (const s of sessions ?? []) {
    const intent = idOf(s.payment_intent);
    if (!intent || !(s.amount_total > 0)) continue;
    out.set(intent, {
      total: s.amount_total, tax: Number(s.total_details?.amount_tax) || 0, invoice: false,
      product: mainProduct(s.line_items?.data, (l) => l.price?.product, names),
      region: regionOf(s.customer_details?.address),
    });
  }
  for (const inv of invoices ?? []) {
    if (!(inv.total > 0)) continue;
    const intents = [idOf(inv.payment_intent), ...(inv.payments?.data ?? []).map((p: any) => idOf(p.payment?.payment_intent))].filter(Boolean) as string[];
    const tax = typeof inv.tax === "number" ? inv.tax : sum(inv.total_taxes ?? inv.total_tax_amounts, (t) => t.amount);
    const sold: Sold = {
      total: inv.total, tax, invoice: true,
      product: mainProduct(inv.lines?.data, (l) => l.pricing?.price_details?.product ?? l.price?.product, names),
      region: regionOf(inv.customer_address ?? inv.customer_shipping?.address),
      termMonths: termOf(inv.lines?.data),
    };
    for (const intent of intents) out.set(intent, sold);
  }
  return { sold: out, readable: sessions !== null && invoices !== null };
}

/** A balance transaction, keeping only what the books need. */
function movementOf(bt: any, sold?: Map<string, Sold>, splitRefund: (chargeId: string | undefined) => boolean = () => false): Movement {
  const src = bt.source;
  const card = src?.payment_method_details?.card;
  const s = typeof src === "object" && src ? sold?.get(idOf(src.payment_intent) ?? "") : undefined;
  // A refund is split only when its charge was stored with a tax line.
  const refundOfOlder = src?.object === "refund" && !splitRefund(idOf(src.charge));
  // Tax in the balance's currency: the same share of this movement as of the sale.
  const tax = s && !refundOfOlder && s.tax > 0 && s.total > 0 ? Math.min(Math.abs(bt.amount), Math.round((Math.abs(bt.amount) * s.tax) / s.total)) : 0;
  return Movement.parse({
    ...(tax > 0 ? { tax } : {}),
    ...(s?.product && src?.object === "charge" ? { product: s.product } : {}),
    ...(s?.region && src?.object === "charge" ? { region: s.region } : {}),
    ...(s?.termMonths && src?.object === "charge" ? { termMonths: s.termMonths } : {}),
    id: bt.id, type: String(bt.type), amount: bt.amount, fee: bt.fee ?? 0, net: bt.net, currency: String(bt.currency).toUpperCase(),
    created: bt.created, sourceId: idOf(src) ?? bt.id,
    chargeId: typeof src === "object" && src?.object === "refund" ? idOf(src.charge) : undefined,
    invoice: typeof src === "object" && src?.object === "charge" ? Boolean(src.invoice) || Boolean(s?.invoice) : undefined,
    card: card?.last4 ? { brand: String(card.brand ?? "card").toLowerCase().replace(/[^a-z_]/g, "_").slice(0, 20), last4: String(card.last4) } : undefined,
  });
}

const SKIP = new Set(["payout", "payout_cancel", "payout_failure", "payout_minimum_balance_hold", "payout_minimum_balance_release"]);

/** The raw event id for a movement: charges and refunds by their own ids, so they stay stable. */
function eventId(m: Movement): string {
  if (m.type === "charge" || m.type === "payment") return `charge:${m.sourceId}`;
  if (m.type === "refund" || m.type === "payment_refund") return `refund:${m.sourceId}`;
  return `bt:${m.id}`;
}

export function createStripeAdapter(deps: StripeDeps): Adapter {
  const now = deps.now ?? (() => new Date());

  function client(connection: Connection) {
    const c = Credentials.safeParse(connection.credentials);
    if (!c.success) throw new AdapterInputError("This connection has no key. Connect it again.");
    return new StripeClient(deps.fetch, c.data.apiKey);
  }

  return {
    key: SOURCE,
    displayName: "Stripe",
    docsPage: "stripe",
    capabilities: ["payments", "refunds", "fees", "payouts"],
    setup: {
      kind: "card_processor",
      description: "Payments, refunds, processing fees and payouts come in on their own, read with a key you make in Stripe.",
      requiredEnv: [],
      keyFields: [
        {
          name: "apiKey", label: "Restricted key", secret: true,
          hint: "In Stripe, open Developers, then API keys, and create a restricted key. Give it Read access to Balance, Charges, Refunds and Payouts, then paste it here. It starts with rk_live_. Add Read access to Checkout Sessions, Invoices and Products too, and each sale also says which product it was for and how much of it was sales tax.",
        },
      ],
    },

    async connect() {
      throw new AdapterInputError("Stripe connects with a restricted key. Enter it on Money sources.");
    },

    async connectWithKeys(values: Record<string, string>, business: BusinessContext) {
      const apiKey = (values.apiKey ?? "").trim();
      if (!/^(rk|sk)_(live|test)_[A-Za-z0-9]{10,}$/.test(apiKey))
        throw new AdapterInputError("Paste the whole key. A restricted key starts with rk_live_ (or rk_test_ for test data).");
      // A test call: the key can read the balance.
      await new StripeClient(deps.fetch, apiKey).get("/v1/balance");
      // Stripe doesn't tell a restricted key which account it belongs to without
      // more access, so the key itself (hashed) tells connections apart.
      const ref = createHash("sha256").update(apiKey).digest("hex").slice(0, 24);
      return {
        credentials: { apiKey },
        externalAccountRef: `key:${ref}`,
        displayName: apiKey.includes("_test_") ? "Stripe (test data)" : "Stripe",
        settings: { currency: business.currency },
      };
    },

    async sync(connection: Connection, cursor: unknown) {
      const api = client(connection);
      const end = Math.floor(now().getTime() / 1000);
      const c = Cursor.safeParse(cursor);
      const today = now();
      const begin = c.success ? c.data.since - LOOKBACK_DAYS * DAY : Math.floor(Date.UTC(today.getUTCFullYear(), 0, 1) / 1000);
      const window = { "created[gte]": String(begin), "created[lte]": String(end) };

      const { sold, readable } = await soldByIntent(api, begin);
      const taxFrom = readable ? Math.min(begin, c.success ? c.data.taxFrom ?? begin : begin) : undefined;
      const events: RawEventInput[] = [];
      const moved: any[] = [];
      for await (const bt of api.list("/v1/balance_transactions", { ...window, "expand[]": "data.source" })) if (!SKIP.has(String(bt.type))) moved.push(bt);
      // When each charge was made: the ones in this window, and (asked one by
      // one, rarely) older charges refunded in it.
      const made = new Map<string, number>();
      for (const bt of moved) if (bt.source?.object === "charge") made.set(bt.source.id, Number(bt.source.created ?? bt.created));
      for (const bt of moved) {
        const src = bt.source;
        const id = src?.object === "refund" ? idOf(src.charge) : undefined;
        if (taxFrom === undefined || !id || made.has(id) || !((sold.get(idOf(src.payment_intent) ?? "")?.tax ?? 0) > 0)) continue;
        try {
          made.set(id, Number((await api.get<any>(`/v1/charges/${encodeURIComponent(id)}`)).created));
        } catch (e) {
          if (e instanceof NeedsReauthError) throw e;
        }
      }
      const splitRefund = (id: string | undefined) => taxFrom !== undefined && id !== undefined && (made.get(id) ?? 0) >= taxFrom;
      for (const bt of moved) {
        const m = movementOf(bt, sold, splitRefund);
        events.push({ source: SOURCE, externalId: eventId(m), payload: m });
      }
      for await (const p of api.list("/v1/payouts", window)) {
        const items: PayoutItem[] = [];
        if (p.automatic) {
          for await (const bt of api.list("/v1/balance_transactions", { payout: p.id })) {
            if (SKIP.has(String(bt.type))) continue;
            const m = movementOf(bt);
            items.push({ id: m.id, type: m.type, sourceId: m.sourceId, amount: m.amount, fee: m.fee, net: m.net });
          }
        }
        const payout = Payout.parse({
          id: p.id, amount: p.amount, currency: String(p.currency).toUpperCase(), status: String(p.status), automatic: Boolean(p.automatic),
          arrivalOn: new Date(p.arrival_date * 1000).toISOString().slice(0, 10), items,
        });
        events.push({ source: SOURCE, externalId: `payout:${p.id}`, payload: payout });
      }
      return { events, nextCursor: { since: end, ...(taxFrom !== undefined ? { taxFrom } : {}) } };
    },

    async disconnect() {
      // The key lives in Stripe; the owner deletes it there. The stored copy is deleted.
    },

    normalize(raw: RawEvent, ctx) {
      const s = Settings.safeParse(ctx.connection.settings);
      const currency = s.success ? s.data.currency : ctx.currency;
      const businessType = s.success ? s.data.businessType : undefined;
      if (raw.externalId.startsWith("payout:")) return normalizePayout(Payout.parse(raw.payload), currency);
      return normalizeMovement(Movement.parse(raw.payload), currency, businessType);
    },
  };
}
/* eslint-enable @typescript-eslint/no-explicit-any */

export const stripeAdapter = createStripeAdapter({ fetch: (...a) => fetch(...a) });
