// Etsy's Open API v3, read with the seller's own Etsy app.
//
// The seller makes an app at etsy.com/developers, adds balance's callback as
// its callback URL, and enters its keystring and shared secret. They then
// sign in at Etsy to let the app read their shop's transactions (scopes
// transactions_r and shops_r), with PKCE as Etsy requires. The access token
// lasts an hour and the refresh token 90 days, so a shop that syncs at least
// that often stays connected; Etsy hands out a new refresh token each time.
//
// The shop payment account ledger is the API's form of the monthly
// statement: every credit and debit on the shop's Etsy balance, in minor
// units. A sale is posted when the order ships (PAYMENT_GROSS, what the buyer
// paid, tax included); its payment gives the processing fee and the receipt
// splits shipping and the sales tax Etsy collected and paid. A refund
// (REFUND) carries its payment adjustments. Deposits to the bank are
// DISBURSE entries. Every other entry (transaction, listing, ads, label and
// subscription fees, and their refunds) is a charge of its own. Sales tax entries are left out: the receipt's tax is
// already recorded as tax Etsy collected and paid. A seller topping up their
// Etsy balance is a transfer, not a cost.

import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import { AdapterInputError, NeedsReauthError, SyncFailedError, type BusinessContext, type Connection, type ConnectOptions } from "@/core/adapter";
import { clip, feedStart, type MarketEvent, type MarketFee, type MarketFeed, type MarketOrder } from "../marketplace/shared";

const CONNECT = "https://www.etsy.com/oauth/connect";
const TOKEN = "https://api.etsy.com/v3/public/oauth/token";
const API = "https://api.etsy.com/v3/application";
const SCOPES = "transactions_r shops_r";
const MAX_PAGES = 100;
const LOOKBACK_DAYS = 3;
/** Etsy reads the ledger a window at a time. */
const WINDOW_DAYS = 30;
const DAY = 86_400;

const Keys = z.object({ keystring: z.string().min(1), secret: z.string().min(1) });
const Pending = z.object({ keys: Keys, verifier: z.string().min(43), redirectUri: z.string().url() });
const Credentials = z.object({
  keys: Keys, shopId: z.number().int().positive(), refreshToken: z.string().min(1), accessToken: z.string().optional(), expiresAt: z.number().optional(),
});
type Credentials = z.infer<typeof Credentials>;
const Cursor = z.object({ since: z.string() });

export interface EtsyDeps {
  fetch: typeof fetch;
  now?: () => Date;
}

/* eslint-disable @typescript-eslint/no-explicit-any */
const apiKey = (k: z.infer<typeof Keys>) => `${k.keystring}:${k.secret}`;
const base64url = (b: Buffer) => b.toString("base64url");

async function token(f: typeof fetch, keys: z.infer<typeof Keys>, body: Record<string, string>) {
  const res = await f(TOKEN, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", "x-api-key": apiKey(keys) },
    body: new URLSearchParams({ client_id: keys.keystring, ...body }).toString(),
  });
  const json = (await res.json().catch(() => ({}))) as any;
  if (res.status === 400 && json?.error === "invalid_grant") throw new NeedsReauthError("Etsy's sign-in for this app expired or was withdrawn.");
  if (res.status === 401 || res.status === 403 || json?.error === "invalid_client")
    throw new AdapterInputError("Etsy didn't accept the keystring and shared secret. Check them on your app's page at Etsy.");
  if (!res.ok || typeof json?.access_token !== "string") throw new Error(`Etsy's sign-in answered ${res.status}. Try again later.`);
  return json as { access_token: string; expires_in: number; refresh_token: string };
}

/** Digits after the point for a currency (2 for USD, 0 for JPY). */
const digitsOf = (currency: string) => new Intl.NumberFormat("en-US", { style: "currency", currency }).resolvedOptions().maximumFractionDigits ?? 2;

/** An Etsy money object ({ amount, divisor, currency_code }) in minor units of the books' currency. */
export function moneyOf(m: any, currency: string): number {
  if (!m || typeof m.amount !== "number") return 0;
  const c = String(m.currency_code ?? currency).toUpperCase();
  if (c !== currency) throw new AdapterInputError(`Etsy shows this shop's money in ${c}, but the books are kept in ${currency}. Use the monthly statement instead.`);
  const divisor = Number(m.divisor) > 0 ? Number(m.divisor) : 10 ** digitsOf(currency);
  return Math.round((m.amount / divisor) * 10 ** digitsOf(currency));
}

const dayOf = (epoch: unknown) => (typeof epoch === "number" && epoch > 0 ? new Date(epoch * 1000).toISOString().slice(0, 10) : undefined);

/** Names for the fee kinds Etsy puts on the ledger. */
const NAMES: [RegExp, string][] = [
  [/^transaction_quantity/, "Etsy transaction fee (quantity)"],
  [/^shipping_transaction/, "Etsy transaction fee on shipping"],
  [/^transaction/, "Etsy transaction fee"],
  [/^offsite_ads/, "Etsy Offsite Ads fee"],
  [/^(prolist|promoted|etsy_ads|ads)/, "Etsy Ads"],
  [/^gift_wrap/, "Etsy gift wrap fee"],
  [/^(renew|auto_renew)/, "Etsy listing renewal fee"],
  [/^listing/, "Etsy listing fee"],
  [/^shipping_label/, "Etsy shipping label"],
  [/^(subscription|etsy_plus|plus)/, "Etsy Plus subscription"],
  [/^vat/, "VAT on Etsy fees"],
  [/^(seller_onboarding|onboarding)/, "Etsy setup fee"],
  [/^payment_processing/, "Etsy payment processing fee"],
];

export function etsyFeeName(ledgerType: string): string {
  const t = ledgerType.toLowerCase();
  const name = NAMES.find(([re]) => re.test(t))?.[1] ?? `Etsy ${t.replace(/_/g, " ").trim() || "fee"}`;
  return (/_refund$/.test(t) ? `${name}, given back` : name).slice(0, 80);
}

/** What kind of money a ledger entry is. */
export function entryKind(e: any): "sale" | "processing" | "refund" | "deposit" | "tax" | "transfer" | "fee" {
  const t = String(e?.ledger_type ?? "").toLowerCase();
  const d = String(e?.description ?? "").toLowerCase();
  if (t === "payment_gross" || (t === "payment" && Number(e?.amount) > 0 && String(e?.reference_type).toLowerCase() === "payment")) return "sale";
  if (t === "payment_processing_fee" || t === "payment_processing_fee_refund") return "processing";
  if (t === "refund" || t === "payment_refund") return "refund";
  if (t.startsWith("disburse") || d.includes("disbursement")) return "deposit";
  if (t.startsWith("sales_tax") || t.startsWith("tax_") || t === "vat_on_order") return "tax";
  if (t.startsWith("recoup") || t.includes("bill_payment") || d.includes("recoupment") || d.includes("bill payment") || t === "payment") return "transfer";
  return "fee";
}

export interface EtsyBatch {
  /** Ledger entries in the window, as Etsy gave them. */
  entries: any[];
  /** The payments posted by the window's sale entries. */
  sold: any[];
  /** The payments behind the window's refunds, by payment id. */
  refunded: Map<string, any>;
  /** Receipts for the sold payments, by receipt id. */
  receipts: Map<string, any>;
}

/** The events one window of the ledger makes. */
export function eventsOfLedger(batch: EtsyBatch, currency: string): MarketEvent[] {
  const out: MarketEvent[] = [];
  const orders = new Map<string, MarketOrder>();
  const receiptOfPayment = (pid: unknown) => {
    const p = batch.refunded.get(String(pid)) ?? batch.sold.find((x) => String(x?.payment_id) === String(pid));
    return p?.receipt_id !== undefined ? String(p.receipt_id) : undefined;
  };
  const amountOf = (e: any) => {
    const c = String(e?.currency ?? currency).toUpperCase();
    if (c !== currency) throw new AdapterInputError(`This Etsy shop keeps its balance in ${c}, but the books are kept in ${currency}. Use the monthly statement instead.`);
    return Math.round(Number(e?.amount) || 0);
  };

  for (const p of batch.sold) {
    const receiptId = p?.receipt_id !== undefined ? String(p.receipt_id) : undefined;
    // Posted when it shipped: the day Etsy credits the sale to the shop's balance.
    const on = dayOf(p?.shipped_timestamp) ?? dayOf(p?.create_timestamp ?? p?.created_timestamp);
    if (!receiptId || !on) continue;
    const gross = moneyOf(p.posted_gross ?? p.amount_gross, currency);
    if (gross <= 0) continue;
    const r = batch.receipts.get(receiptId);
    const tax = r ? moneyOf(r.total_tax_cost, currency) + moneyOf(r.total_vat_cost, currency) : 0;
    const shipping = r ? moneyOf(r.total_shipping_cost, currency) : 0;
    const fees: MarketFee[] = [];
    const processing = moneyOf(p.posted_fees ?? p.amount_fees, currency);
    if (processing !== 0) fees.push({ kind: "marketplace", label: "Etsy payment processing fee", amount: processing });
    const lines = Array.isArray(r?.transactions) ? r.transactions : [];
    const top = [...lines].sort((a, b) => moneyOf(b?.price, currency) * (b?.quantity ?? 1) - moneyOf(a?.price, currency) * (a?.quantity ?? 1))[0];
    const title = clip(String(top?.title ?? ""), 200);
    const sku = lines.length === 1 ? clip(String(top?.sku ?? ""), 80) : undefined;
    const o: MarketOrder = {
      version: 1, kind: "order", id: receiptId, on,
      ...(title ? { title } : {}), ...(sku ? { sku } : {}),
      itemMinor: Math.max(0, gross - tax - shipping), shippingMinor: Math.min(shipping, gross), taxMinor: Math.min(tax, Math.max(0, gross - shipping)), fees,
    };
    orders.set(receiptId, o);
  }

  for (const e of batch.entries) {
    const kind = entryKind(e);
    const on = dayOf(e?.created_timestamp ?? e?.create_date);
    const amount = amountOf(e);
    if (!on || amount === 0 || kind === "sale" || kind === "processing" || kind === "tax" || kind === "transfer") continue;
    const entryId = String(e?.entry_id ?? "").slice(0, 60);
    if (!entryId) continue;
    if (kind === "deposit") {
      // Money sent to the bank leaves the Etsy balance; a deposit the bank sent back is left for the owner to see on the bank line.
      if (amount < 0) out.push({ version: 1, kind: "payout", id: `ledger:${entryId}`, on, amountMinor: -amount });
      continue;
    }
    if (kind === "refund") {
      const adjustments = Array.isArray(e?.payment_adjustments) ? e.payment_adjustments : [];
      let counted = 0;
      for (const a of adjustments) {
        if (a?.is_success === false) continue;
        const receiptId = receiptOfPayment(a?.payment_id);
        const back = Math.round(Math.abs(Number(a?.shop_total_adjustment_amount ?? a?.total_adjustment_amount) || 0));
        if (!receiptId || back <= 0) continue;
        const items = Array.isArray(a?.payment_adjustment_items) ? a.payment_adjustment_items : [];
        const tax = Math.min(back, items.filter((i: any) => /tax|vat/i.test(String(i?.adjustment_type ?? "")))
          .reduce((s: number, i: any) => s + Math.abs(Math.round(Number(i?.shop_amount ?? i?.amount) || 0)), 0));
        const feesBack = Math.round(Math.abs(Number(a?.total_fee_adjustment_amount) || 0));
        out.push({
          version: 1, kind: "refund", id: `${receiptId}:${String(a?.payment_adjustment_id ?? entryId)}`.slice(0, 160), order: receiptId, on, amountMinor: back, taxMinor: tax,
          fees: feesBack ? [{ kind: "marketplace", label: "Fees Etsy gave back", amount: -feesBack }] : [],
        });
        counted += back - feesBack;
      }
      // A refund Etsy didn't explain is still money out: kept as a charge so the balance adds up.
      if (counted === 0) out.push({ version: 1, kind: "charge", id: `ledger:${entryId}`, on, fee: { kind: "marketplace", label: "Etsy refund to a buyer", amount: -amount } });
      continue;
    }
    // Each fee stays a charge of its own: Etsy charges an order's transaction fee when it sells,
    // but posts the sale when it ships, so the two often fall in different syncs.
    const type = String(e?.ledger_type ?? "");
    out.push({
      version: 1, kind: "charge", id: `ledger:${entryId}`, on,
      fee: { kind: /shipping_label/i.test(type) ? "shipping_label" : "marketplace", label: etsyFeeName(type), amount: -amount },
    });
  }
  return [...orders.values(), ...out];
}

export function etsyFeed(deps: EtsyDeps): MarketFeed {
  const now = deps.now ?? (() => new Date());
  const f = deps.fetch;

  async function get(creds: Credentials, path: string, params: Record<string, string> = {}) {
    const q = new URLSearchParams(params);
    const res = await f(`${API}${path}${q.size ? `?${q}` : ""}`, {
      headers: { authorization: `Bearer ${creds.accessToken}`, "x-api-key": apiKey(creds.keys), accept: "application/json" },
    });
    if (res.status === 401) throw new NeedsReauthError("Etsy didn't accept this sign-in.");
    if (res.status === 403) throw new AdapterInputError("Your Etsy app can't read this shop's transactions. Sign in again and allow it.");
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`Etsy answered ${res.status}. Try again later.`);
    return (await res.json()) as any;
  }

  async function ledger(creds: Credentials, from: number, to: number) {
    const out: any[] = [];
    for (let start = from; start < to; start += WINDOW_DAYS * DAY) {
      const end = Math.min(to, start + WINDOW_DAYS * DAY);
      for (let page = 0; ; page++) {
        if (page >= MAX_PAGES) throw new Error("Etsy sent more pages than expected. Try again later.");
        const r = await get(creds, `/shops/${creds.shopId}/payment-account/ledger-entries`, {
          min_created: String(start), max_created: String(end), limit: "100", offset: String(page * 100),
        });
        const xs = Array.isArray(r?.results) ? r.results : [];
        out.push(...xs);
        if (xs.length < 100) break;
      }
    }
    return out;
  }

  return {
    setup: {
      kind: "marketplace",
      signIn: true,
      description: "Sales, refunds, fees and deposits come in on their own, read with an app you make at Etsy.",
      requiredEnv: [],
      keyFields: [
        { name: "keystring", label: "Keystring", hint: "At etsy.com/developers, open Your apps and create an app (or open yours). Copy its keystring." },
        { name: "secret", label: "Shared secret", secret: true, hint: "From the same app. Add the address shown above as one of the app's callback URLs." },
      ],
    },

    async connect(_business: BusinessContext, options?: ConnectOptions) {
      const keys = Keys.safeParse({ keystring: options?.keys?.keystring, secret: options?.keys?.secret });
      if (!keys.success || !options) throw new AdapterInputError("Enter the keystring and shared secret.");
      const verifier = base64url(randomBytes(48));
      const url = new URL(CONNECT);
      url.search = new URLSearchParams({
        response_type: "code", client_id: keys.data.keystring, redirect_uri: options.redirectUri, scope: SCOPES, state: options.state,
        code_challenge: base64url(createHash("sha256").update(verifier).digest()), code_challenge_method: "S256",
      }).toString();
      return { redirectUrl: url.toString(), pending: { keys: keys.data, verifier, redirectUri: options.redirectUri } };
    },

    async finishConnect(params: Record<string, string>, pending: unknown, business: BusinessContext) {
      const p = Pending.safeParse(pending);
      if (!p.success) throw new AdapterInputError("This sign-in has expired. Start connecting again.");
      if (!params.code) throw new AdapterInputError(params.error === "access_denied" ? "Etsy sign-in was cancelled." : "Etsy didn't send a sign-in code back. Try again.");
      const t = await token(f, p.data.keys, { grant_type: "authorization_code", redirect_uri: p.data.redirectUri, code: params.code, code_verifier: p.data.verifier });
      const start: Credentials = { keys: p.data.keys, shopId: 1, refreshToken: t.refresh_token, accessToken: t.access_token, expiresAt: now().getTime() + (t.expires_in - 60) * 1000 };
      const me = await get(start, "/users/me");
      const shopId = Number(me?.shop_id);
      if (!(shopId > 0)) throw new AdapterInputError("That Etsy account has no shop. Sign in with the account that owns the shop.");
      const shop = await get({ ...start, shopId }, `/shops/${shopId}`).catch(() => null);
      return {
        credentials: { ...start, shopId } satisfies Credentials,
        externalAccountRef: `etsy-shop:${shopId}`,
        displayName: shop?.shop_name ? `Etsy: ${String(shop.shop_name).slice(0, 40)}` : "Etsy",
        settings: { currency: business.currency },
      };
    },

    async sync(connection: Connection, cursor: unknown) {
      const c = Credentials.safeParse(connection.credentials);
      if (!c.success) throw new AdapterInputError("This connection has no Etsy sign-in. Connect it again.");
      let creds: Credentials = c.data;
      let renewed = false;
      if (!creds.accessToken || !creds.expiresAt || creds.expiresAt <= now().getTime()) {
        const t = await token(f, creds.keys, { grant_type: "refresh_token", refresh_token: creds.refreshToken });
        creds = { ...creds, accessToken: t.access_token, refreshToken: t.refresh_token || creds.refreshToken, expiresAt: now().getTime() + (t.expires_in - 60) * 1000 };
        renewed = true;
      }
      const currency = String((connection.settings as { currency?: string }).currency ?? "").toUpperCase() || "USD";
      try {
        const prev = Cursor.safeParse(cursor);
        const end = now();
        const begin = feedStart(connection.settings, prev.success ? prev.data.since : undefined, end, LOOKBACK_DAYS);
        const entries = await ledger(creds, Math.floor(begin.getTime() / 1000), Math.floor(end.getTime() / 1000));

        // The payments the sale entries posted, as Etsy links them.
        const saleIds = entries.filter((e) => entryKind(e) === "sale" && e.entry_id).map((e) => String(e.entry_id));
        const sold = new Map<string, any>();
        for (let i = 0; i < saleIds.length; i += 25) {
          const r = await get(creds, `/shops/${creds.shopId}/payment-account/ledger-entries/payments`, { ledger_entry_ids: saleIds.slice(i, i + 25).join(",") });
          for (const p of Array.isArray(r?.results) ? r.results : []) sold.set(String(p.payment_id), p);
        }
        // The payments refunds were made against, for their order numbers.
        const refundIds = new Set<string>();
        for (const e of entries)
          if (entryKind(e) === "refund") for (const a of Array.isArray(e.payment_adjustments) ? e.payment_adjustments : []) if (a?.payment_id && !sold.has(String(a.payment_id))) refundIds.add(String(a.payment_id));
        const refunded = new Map<string, any>();
        const ids = [...refundIds];
        for (let i = 0; i < ids.length; i += 50) {
          const r = await get(creds, `/shops/${creds.shopId}/payments`, { payment_ids: ids.slice(i, i + 50).join(",") });
          for (const p of Array.isArray(r?.results) ? r.results : []) refunded.set(String(p.payment_id), p);
        }
        const receipts = new Map<string, any>();
        for (const p of sold.values()) {
          const id = String(p.receipt_id ?? "");
          if (!id || receipts.has(id)) continue;
          const r = await get(creds, `/shops/${creds.shopId}/receipts/${encodeURIComponent(id)}`);
          if (r) receipts.set(id, r);
        }
        const events = eventsOfLedger({ entries, sold: [...sold.values()], refunded, receipts }, currency);
        return { events, nextCursor: { since: end.toISOString() }, ...(renewed ? { credentials: creds } : {}) };
      } catch (e) {
        if (renewed) throw new SyncFailedError(e instanceof Error ? e.message : "Etsy sync didn't finish.", creds, e);
        throw e;
      }
    },
  };
}
/* eslint-enable @typescript-eslint/no-explicit-any */
