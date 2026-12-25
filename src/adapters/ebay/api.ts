// eBay's Finances API, read with the seller's own developer app.
//
// The seller makes an app in the eBay Developers Program and enters its App
// ID, Cert ID and RuName (the name eBay gives the sign-in settings, whose
// "auth accepted URL" is two pans' callback). They then sign in at eBay to
// let that app read their finances (scope sell.finances). eBay sends back a
// code that is traded for a refresh token (good for about 18 months) and an
// access token (two hours); each sync gets a fresh access token.
//
// getTransactions gives every movement on the seller's eBay balance: a SALE
// is credited with its fees already taken (amount is the net; the fees are
// listed per line, and totalFeeBasisAmount is what the buyer paid, sales tax
// included). A REFUND is debited, with any fees eBay gave back. Shipping
// labels, other charges, disputes and credits come as their own types, and
// getPayouts gives the money sent to the bank. The events are the same kinds
// the transaction report gives, so the ledger treats them the same way.
//
// eBay asks for signed requests for sellers in the EU and the UK; this feed
// doesn't sign them, so those sellers keep using the report upload.

import { createHash } from "node:crypto";
import { z } from "zod";
import { AdapterInputError, NeedsReauthError, SyncFailedError, type BusinessContext, type Connection, type ConnectOptions } from "@/core/adapter";
import { parseAmount } from "@/core/money";
import { clip, feedStart, type MarketEvent, type MarketFee, type MarketFeed } from "../marketplace/shared";

const AUTH = "https://auth.ebay.com/oauth2/authorize";
const TOKEN = "https://api.ebay.com/identity/v1/oauth2/token";
const FINANCES = "https://apiz.ebay.com/sell/finances/v1";
const SCOPE = "https://api.ebay.com/oauth/api_scope/sell.finances";
const MAX_PAGES = 50;
const LOOKBACK_DAYS = 14;

const Keys = z.object({ appId: z.string().min(1), certId: z.string().min(1), ruName: z.string().min(1) });
const Pending = z.object({ keys: Keys });
const Credentials = z.object({
  keys: Keys, refreshToken: z.string().min(1), accessToken: z.string().optional(), expiresAt: z.number().optional(),
});
type Credentials = z.infer<typeof Credentials>;
const Cursor = z.object({ since: z.string() });

export interface EbayDeps {
  fetch: typeof fetch;
  now?: () => Date;
}

/* eslint-disable @typescript-eslint/no-explicit-any */
const basic = (k: z.infer<typeof Keys>) => `Basic ${Buffer.from(`${k.appId}:${k.certId}`).toString("base64")}`;

async function token(f: typeof fetch, keys: z.infer<typeof Keys>, body: Record<string, string>) {
  const res = await f(TOKEN, {
    method: "POST",
    headers: { authorization: basic(keys), "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(body).toString(),
  });
  const json = (await res.json().catch(() => ({}))) as any;
  if (res.status === 400 && json?.error === "invalid_grant") throw new NeedsReauthError("eBay's sign-in for this app expired or was withdrawn.");
  if (res.status === 401 || json?.error === "invalid_client") throw new AdapterInputError("eBay didn't accept the App ID and Cert ID. Check them on your app's keys page.");
  if (!res.ok || typeof json?.access_token !== "string") throw new Error(`eBay's sign-in answered ${res.status}. Try again later.`);
  return json as { access_token: string; expires_in: number; refresh_token?: string };
}

/** An eBay amount ({ value: "12.34", currency: "USD" }) in minor units, checked against the books' currency. */
function amountOf(a: any, currency: string): number {
  if (!a || a.value === undefined || a.value === null || a.value === "") return 0;
  const c = String(a.currency ?? "").toUpperCase();
  if (c && c !== currency) throw new AdapterInputError(`eBay keeps this balance in ${c}, but the books are kept in ${currency}. Use the transaction report instead.`);
  return Math.abs(parseAmount(String(a.value), currency));
}

const FEE_NAMES: Record<string, string> = {
  FINAL_VALUE_FEE: "eBay final value fee",
  FINAL_VALUE_FEE_FIXED_PER_ORDER: "eBay per-order fee",
  INTERNATIONAL_FEE: "eBay international fee",
  AD_FEE: "eBay promoted listings fee",
  BELOW_STANDARD_SHIPPING_FEE: "eBay below-standard fee",
  HIGH_ITEM_NOT_AS_DESCRIBED_FEE: "eBay not-as-described fee",
  REGULATORY_OPERATING_FEE: "eBay regulatory operating fee",
  PAYMENT_DISPUTE_FEE: "eBay payment dispute fee",
  INSERTION_FEE: "eBay insertion fee",
  STORE_SUBSCRIPTION_FEE: "eBay Store subscription",
  EXPRESS_PAYOUT_FEE: "eBay instant payout fee",
};
export const feeName = (type: unknown) => {
  const t = String(type ?? "").toUpperCase();
  if (FEE_NAMES[t]) return FEE_NAMES[t];
  const words = t.toLowerCase().replace(/_/g, " ").trim();
  return words ? `eBay ${words}`.slice(0, 80) : "eBay fee";
};

/** The fees on a sale or refund, read line by line, plus whatever the total has that the lines don't name. */
function feesOf(t: any, currency: string, sign: 1 | -1, label: string): { fees: MarketFee[]; total: number } {
  const fees: MarketFee[] = [];
  for (const line of Array.isArray(t.orderLineItems) ? t.orderLineItems : [])
    for (const f of Array.isArray(line?.marketplaceFees) ? line.marketplaceFees : []) {
      const amount = amountOf(f?.amount, currency);
      if (amount) fees.push({ kind: "marketplace", label: feeName(f?.feeType), amount: sign * amount });
    }
  const listed = fees.reduce((s, f) => s + Math.abs(f.amount), 0);
  const total = t.totalFeeAmount ? amountOf(t.totalFeeAmount, currency) : listed;
  if (total !== listed) fees.push({ kind: "marketplace", label, amount: sign * (total - listed) });
  return { fees, total };
}

/** One getTransactions record as the event the report would give for it. Null for money that isn't income or a cost (transfers, loan repayments, holds). */
export function eventOfTransaction(t: any, currency: string): MarketEvent | null {
  const type = String(t?.transactionType ?? "").toUpperCase();
  const on = String(t?.transactionDate ?? "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(on)) return null;
  const credit = String(t?.bookingEntry ?? "").toUpperCase() === "CREDIT";
  const amount = amountOf(t?.amount, currency);
  const payout = typeof t?.payoutId === "string" && t.payoutId ? t.payoutId.slice(0, 120) : undefined;
  const id = String(t?.transactionId ?? "").slice(0, 100);
  const order = typeof t?.orderId === "string" && t.orderId ? t.orderId.slice(0, 100) : undefined;
  const tax = amountOf(t?.eBayCollectedTaxAmount ?? t?.ebayCollectedTaxAmount, currency);

  if (type === "SALE") {
    if (!order) return null;
    const { fees, total } = feesOf(t, currency, 1, "Other eBay fees on the order");
    // What the buyer paid, less the sales tax eBay collected: the net plus the fees.
    const basis = t.totalFeeBasisAmount ? amountOf(t.totalFeeBasisAmount, currency) : 0;
    const item = basis > 0 ? basis - tax : (credit ? amount : -amount) + total;
    const rest = item - total - (credit ? amount : -amount);
    if (rest !== 0) fees.push({ kind: "marketplace", label: "Other eBay charges on the order", amount: rest });
    if (item + tax <= 0) return null;
    return { version: 1, kind: "order", id: order, on, itemMinor: Math.max(0, item), shippingMinor: 0, taxMinor: tax, fees, payout };
  }
  if (type === "REFUND") {
    if (!order) return null;
    const { fees, total } = feesOf(t, currency, -1, "Other fees eBay gave back");
    // What the seller paid out, plus the fees eBay gave back, plus the sales tax eBay gave back itself.
    const back = (credit ? -amount : amount) + total + tax;
    if (back <= 0) return null;
    return { version: 1, kind: "refund", id: `${order}:${id || on}`.slice(0, 160), order, on, amountMinor: back, taxMinor: tax, fees, payout };
  }
  if (type === "TRANSFER" || type === "LOAN_REPAYMENT" || type === "WITHDRAWAL") return null;
  if (!amount || !id) return null;
  const memo = clip(String(t?.transactionMemo ?? ""), 60);
  const kind = type === "SHIPPING_LABEL" ? "shipping_label" as const : "marketplace" as const;
  const label = type === "SHIPPING_LABEL" ? "eBay shipping label"
    : type === "NON_SALE_CHARGE" ? feeName(t?.feeType)
    : type === "DISPUTE" ? "eBay payment dispute"
    : type === "CREDIT" ? (memo ? `eBay credit: ${memo}` : "eBay credit").slice(0, 80)
    : (memo ?? feeName(type)).slice(0, 80);
  return { version: 1, kind: "charge", id: `${type.toLowerCase()}:${id}`.slice(0, 160), on, fee: { kind, label, amount: credit ? -amount : amount }, payout };
}

/** A payout that reached the bank, and the instant payout fee when there was one. */
export function eventsOfPayout(p: any, currency: string): MarketEvent[] {
  if (String(p?.payoutStatus ?? "").toUpperCase() !== "SUCCEEDED") return [];
  const id = String(p?.payoutId ?? "").slice(0, 120);
  const on = String(p?.payoutDate ?? "").slice(0, 10);
  const amount = amountOf(p?.amount, currency);
  if (!id || !/^\d{4}-\d{2}-\d{2}$/.test(on) || amount <= 0) return [];
  const out: MarketEvent[] = [{ version: 1, kind: "payout", id, on, amountMinor: amount }];
  const fee = amountOf(p?.totalFee, currency);
  if (fee > 0) out.push({ version: 1, kind: "charge", id: `payout-fee:${id}`, on, fee: { kind: "marketplace", label: "eBay instant payout fee", amount: fee }, payout: id });
  return out;
}

export function ebayFeed(deps: EbayDeps): MarketFeed {
  const now = deps.now ?? (() => new Date());
  const f = deps.fetch;

  async function get(access: string, path: string, params: Record<string, string | string[]>) {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) for (const x of [v].flat()) q.append(k, x);
    const res = await f(`${FINANCES}${path}?${q}`, { headers: { authorization: `Bearer ${access}`, accept: "application/json" } });
    if (res.status === 401) throw new NeedsReauthError("eBay didn't accept this sign-in.");
    if (res.status === 403) {
      const text = await res.text().catch(() => "");
      if (/signature/i.test(text))
        throw new AdapterInputError("eBay asks for signed requests for sellers in the EU and the UK, which two pans doesn't send yet. Bring in the transaction report instead.");
      throw new AdapterInputError("Your eBay app can't read finances. Sign in again and allow it to view your financial data.");
    }
    if (!res.ok) throw new Error(`eBay answered ${res.status}. Try again later.`);
    return (await res.json()) as any;
  }

  async function* pages(access: string, path: string, key: string, params: Record<string, string | string[]>, limit: number) {
    for (let page = 0; page < MAX_PAGES; page++) {
      const r = await get(access, path, { ...params, limit: String(limit), offset: String(page * limit) });
      const xs = Array.isArray(r?.[key]) ? r[key] : [];
      yield* xs;
      if (xs.length < limit || (typeof r?.total === "number" && (page + 1) * limit >= r.total)) return;
    }
    throw new Error("eBay sent more pages than expected. Try again later.");
  }

  return {
    setup: {
      kind: "marketplace",
      signIn: true,
      description: "Sales, refunds, fees, shipping labels and payouts come in on their own, read with an app you make at eBay.",
      requiredEnv: [],
      keyFields: [
        { name: "appId", label: "App ID (Client ID)", hint: "At developer.ebay.com, open Application Keys and create a Production keyset. Copy its App ID." },
        { name: "certId", label: "Cert ID (Client Secret)", secret: true, hint: "From the same Production keyset." },
        {
          name: "ruName", label: "RuName",
          hint: "Next to the keyset, open User Tokens, then Get a Token from eBay via Your Application, and add eBay redirect URL settings. Set its auth accepted URL to the address shown above, and copy the RuName eBay gives it.",
        },
      ],
    },

    async connect(_business: BusinessContext, options?: ConnectOptions) {
      const keys = Keys.safeParse({ appId: options?.keys?.appId, certId: options?.keys?.certId, ruName: options?.keys?.ruName });
      if (!keys.success || !options) throw new AdapterInputError("Enter the App ID, Cert ID and RuName.");
      const url = new URL(AUTH);
      url.search = new URLSearchParams({
        client_id: keys.data.appId, redirect_uri: keys.data.ruName, response_type: "code", scope: SCOPE, state: options.state,
      }).toString();
      return { redirectUrl: url.toString(), pending: { keys: keys.data } };
    },

    async finishConnect(params: Record<string, string>, pending: unknown, business: BusinessContext) {
      const p = Pending.safeParse(pending);
      if (!p.success) throw new AdapterInputError("This sign-in has expired. Start connecting again.");
      if (!params.code) throw new AdapterInputError(params.error === "access_denied" ? "eBay sign-in was cancelled." : "eBay didn't send a sign-in code back. Try again.");
      const t = await token(f, p.data.keys, { grant_type: "authorization_code", code: params.code, redirect_uri: p.data.keys.ruName });
      if (!t.refresh_token) throw new AdapterInputError("eBay didn't give a lasting sign-in. Try again.");
      return {
        credentials: { keys: p.data.keys, refreshToken: t.refresh_token, accessToken: t.access_token, expiresAt: now().getTime() + (t.expires_in - 60) * 1000 } satisfies Credentials,
        // One sign-in is one seller account; the token (hashed) tells connections apart.
        externalAccountRef: `ebay:${createHash("sha256").update(t.refresh_token).digest("hex").slice(0, 24)}`,
        displayName: "eBay",
        settings: { currency: business.currency },
      };
    },

    async sync(connection: Connection, cursor: unknown) {
      const c = Credentials.safeParse(connection.credentials);
      if (!c.success) throw new AdapterInputError("This connection has no eBay sign-in. Connect it again.");
      let creds: Credentials = c.data;
      let renewed = false;
      if (!creds.accessToken || !creds.expiresAt || creds.expiresAt <= now().getTime()) {
        const t = await token(f, creds.keys, { grant_type: "refresh_token", refresh_token: creds.refreshToken, scope: SCOPE });
        creds = { ...creds, accessToken: t.access_token, expiresAt: now().getTime() + (t.expires_in - 60) * 1000, ...(t.refresh_token ? { refreshToken: t.refresh_token } : {}) };
        renewed = true;
      }
      const currency = String((connection.settings as { currency?: string }).currency ?? "").toUpperCase() || "USD";
      try {
        const prev = Cursor.safeParse(cursor);
        const end = now();
        const begin = feedStart(connection.settings, prev.success ? prev.data.since : undefined, end, LOOKBACK_DAYS);
        const range = `[${begin.toISOString()}..${end.toISOString()}]`;
        const events: MarketEvent[] = [];
        for await (const t of pages(creds.accessToken!, "/transaction", "transactions", { filter: `transactionDate:${range}`, sort: "transactionDate" }, 1000)) {
          const e = eventOfTransaction(t, currency);
          if (e) events.push(e);
        }
        for await (const p of pages(creds.accessToken!, "/payout", "payouts", { filter: [`payoutDate:${range}`, "payoutStatus:{SUCCEEDED}"], sort: "payoutDate" }, 200))
          events.push(...eventsOfPayout(p, currency));
        return { events, nextCursor: { since: end.toISOString() }, ...(renewed ? { credentials: creds } : {}) };
      } catch (e) {
        if (renewed) throw new SyncFailedError(e instanceof Error ? e.message : "eBay sync didn't finish.", creds, e);
        throw e;
      }
    },
  };
}
/* eslint-enable @typescript-eslint/no-explicit-any */
