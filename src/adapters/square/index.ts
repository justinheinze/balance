// Card processor adapter (Square): payments, refunds, fees and payouts.
//
// connect()       sends the owner to the processor's OAuth page.
// finishConnect() trades the returned code for tokens.
// sync()          reads payments, refunds and payouts since the cursor (with
//                 a week of overlap so late refunds and status changes are
//                 picked up), and stores each payment with its order,
//                 refunds and catalog item types as one raw event, and each
//                 payout with its entries as another. Safe to run twice:
//                 unchanged objects make identical raw events, which the
//                 store ignores.
//                 Gift card activity (cards sold, loaded and spent) is read
//                 for the same payments, so each gift card sale and gift
//                 card payment names the card by the last four digits of its
//                 number. Connections made before gift cards were read lack
//                 that permission; they keep syncing without card links
//                 until the owner reconnects.
// handleSourceWebhook() checks the HMAC signature and asks for a sync; the
//                 notification body itself is never trusted as data.

import { createHmac, timingSafeEqual } from "node:crypto";
import type { Adapter, BusinessContext, Connection, ConnectOptions, InboundRequest, RawEvent, RawEventInput } from "@/core/adapter";
import { AdapterInputError } from "@/core/adapter";
import { MissingScopeError, oauth, SquareClient, type SquareEnv } from "./api";
import {
  giftCardLinks, normalizePayment, normalizePayout, sanitizeActivity, sanitizeEntry, sanitizeOrder, sanitizePayment, sanitizePayout, sanitizeRefund,
  type PaymentBundle, type PayoutBundle, type SqGiftCardActivity, type SqOrder, type SqPayment, type SqRefund,
} from "./normalize";

const SOURCE = "square";
const SCOPES = ["MERCHANT_PROFILE_READ", "PAYMENTS_READ", "ORDERS_READ", "ITEMS_READ", "PAYOUTS_READ", "GIFTCARDS_READ"];
const LOOKBACK_DAYS = 7;
const REFRESH_WITHIN_DAYS = 7;
const DAY = 86_400_000;

interface Credentials {
  accessToken: string;
  refreshToken: string;
  expiresAt: string;
  merchantId: string;
}
interface Cursor {
  since: string; // ISO instant of the previous sync's end
}

export interface SquareDeps {
  fetch: typeof fetch;
  env: SquareEnv;
  now?: () => Date;
}

const chunks = <T,>(xs: T[], n: number) => Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n));

export function createSquareAdapter(deps: SquareDeps): Adapter {
  const now = deps.now ?? (() => new Date());
  const env = deps.env;

  function credentialsOf(connection: Connection): Credentials {
    const c = connection.credentials as Partial<Credentials> | undefined;
    if (!c?.accessToken || !c.refreshToken || !c.merchantId) throw new AdapterInputError("This connection has no stored authorization.");
    return c as Credentials;
  }

  async function refreshIfNeeded(c: Credentials): Promise<Credentials | undefined> {
    if (new Date(c.expiresAt).getTime() - now().getTime() > REFRESH_WITHIN_DAYS * DAY) return undefined;
    const t = await oauth<{ access_token: string; refresh_token?: string; expires_at: string; merchant_id: string }>(
      deps.fetch, env, "/oauth2/token",
      { client_id: env.SQUARE_APPLICATION_ID, client_secret: env.SQUARE_APPLICATION_SECRET, grant_type: "refresh_token", refresh_token: c.refreshToken },
    );
    return { accessToken: t.access_token, refreshToken: t.refresh_token ?? c.refreshToken, expiresAt: t.expires_at, merchantId: t.merchant_id ?? c.merchantId };
  }

  return {
    key: SOURCE,
    displayName: "Square",
    docsPage: "square",
    capabilities: ["payments", "refunds", "fees", "payouts", "gift_cards"],
    setup: {
      kind: "card_processor",
      description: "Card payments, refunds, processing fees and deposits come in on their own.",
      requiredEnv: ["SQUARE_APPLICATION_ID", "SQUARE_APPLICATION_SECRET"],
    },

    async connect(_business: BusinessContext, options?: ConnectOptions) {
      if (!options) throw new AdapterInputError("Connecting needs a callback URL.");
      const u = new URL("/oauth2/authorize", env.SQUARE_ENVIRONMENT === "production" ? "https://connect.squareup.com" : "https://connect.squareupsandbox.com");
      u.searchParams.set("client_id", env.SQUARE_APPLICATION_ID ?? "");
      u.searchParams.set("scope", SCOPES.join(" "));
      u.searchParams.set("session", "false");
      u.searchParams.set("state", options.state);
      u.searchParams.set("redirect_uri", options.redirectUri);
      return { redirectUrl: u.href };
    },

    async finishConnect(params) {
      if (params.error) throw new AdapterInputError(params.error === "access_denied" ? "Access was declined at Square." : "Square didn't finish connecting.");
      if (!params.code) throw new AdapterInputError("Square didn't send an authorization code.");
      const t = await oauth<{ access_token: string; refresh_token: string; expires_at: string; merchant_id: string }>(
        deps.fetch, env, "/oauth2/token",
        { client_id: env.SQUARE_APPLICATION_ID, client_secret: env.SQUARE_APPLICATION_SECRET, code: params.code, grant_type: "authorization_code" },
      );
      const credentials: Credentials = { accessToken: t.access_token, refreshToken: t.refresh_token, expiresAt: t.expires_at, merchantId: t.merchant_id };
      const me = await new SquareClient(deps.fetch, env, t.access_token).get<{ merchant?: { business_name?: string } }>("/v2/merchants/me");
      const name = me.merchant?.business_name?.slice(0, 60);
      return { credentials, externalAccountRef: t.merchant_id, displayName: name ? `Square · ${name}` : "Square", settings: { productItemIds: [] } };
    },

    async sync(connection: Connection, cursor: unknown) {
      let creds = credentialsOf(connection);
      const refreshed = await refreshIfNeeded(creds);
      if (refreshed) creds = refreshed;
      const api = new SquareClient(deps.fetch, env, creds.accessToken);
      const end = now();
      const since = (cursor as Cursor | null)?.since;
      const begin = since
        ? new Date(new Date(since).getTime() - LOOKBACK_DAYS * DAY)
        : new Date(Date.UTC(end.getUTCFullYear(), 0, 1)); // first sync: since January 1
      const window = { begin_time: begin.toISOString(), end_time: end.toISOString(), sort_order: "ASC" };

      const payments = new Map<string, SqPayment>();
      for await (const p of api.pages<Record<string, unknown>>("/v2/payments", { ...window, limit: "100" }, "payments"))
        payments.set(String(p.id), sanitizePayment(p));
      const refunds = new Map<string, SqRefund>();
      for await (const r of api.pages<Record<string, unknown>>("/v2/refunds", { ...window, limit: "100" }, "refunds"))
        refunds.set(String(r.id), sanitizeRefund(r));

      // Payments refunded in this window but created before it.
      const touched = new Set([...payments.keys(), ...[...refunds.values()].map((r) => r.payment_id)]);
      const getPayment = async (id: string) => {
        if (!payments.has(id)) payments.set(id, sanitizePayment((await api.get<{ payment: Record<string, unknown> }>(`/v2/payments/${id}`)).payment));
        return payments.get(id)!;
      };
      for (const id of touched) await getPayment(id);

      const orderIds = [...new Set([...touched].map((id) => payments.get(id)!.order_id).filter((x): x is string => !!x))];
      const orders = new Map<string, SqOrder & { tenderPaymentIds: string[] }>();
      for (const ids of chunks(orderIds, 100)) {
        const res = await api.post<{ orders?: Record<string, any>[] }>("/v2/orders/batch-retrieve", { order_ids: ids });
        for (const o of res.orders ?? [])
          orders.set(o.id, { ...sanitizeOrder(o), tenderPaymentIds: (o.tenders ?? []).map((t: any) => t.payment_id ?? t.id).filter(Boolean) });
      }
      for (const o of orders.values()) for (const id of o.tenderPaymentIds) await getPayment(id);
      const getRefund = async (id: string) => {
        if (!refunds.has(id)) refunds.set(id, sanitizeRefund((await api.get<{ refund: Record<string, unknown> }>(`/v2/refunds/${id}`)).refund));
        return refunds.get(id)!;
      };
      for (const id of touched) for (const rid of payments.get(id)!.refund_ids ?? []) await getRefund(rid);

      const variationIds = [...new Set([...orders.values()].flatMap((o) => (o.line_items ?? []).map((l) => l.catalog_object_id).filter((x): x is string => !!x)))];
      const items: PaymentBundle["items"] = {};
      for (const ids of chunks(variationIds, 1000)) {
        const res = await api.post<{ objects?: any[]; related_objects?: any[] }>("/v2/catalog/batch-retrieve", { object_ids: ids, include_related_objects: true });
        const parents = new Map((res.related_objects ?? []).filter((o) => o.type === "ITEM").map((o) => [o.id, o]));
        for (const v of res.objects ?? []) {
          if (v.type !== "ITEM_VARIATION") continue;
          const itemId = v.item_variation_data?.item_id;
          const parent = parents.get(itemId);
          items[v.id] = { itemId, productType: parent?.item_data?.product_type ?? null, name: parent?.item_data?.name?.slice(0, 120) ?? null };
        }
      }

      // Gift card activity from the earliest payment in this batch, so a card
      // sold months ago and refunded today is still linked to its card.
      const activities: SqGiftCardActivity[] = [];
      const hasGiftCards = [...touched].some((id) => {
        const p = payments.get(id)!;
        const o = p.order_id ? orders.get(p.order_id) : undefined;
        return p.card_details?.card?.card_brand === "SQUARE_GIFT_CARD" || (o?.line_items ?? []).some((l) => l.item_type === "GIFT_CARD");
      });
      if (hasGiftCards) {
        const earliest = Math.min(...[...touched].map((id) => new Date(payments.get(id)!.created_at).getTime()));
        const from = new Date(Math.min(earliest - 3_600_000, begin.getTime())).toISOString();
        try {
          for await (const a of api.pages<Record<string, unknown>>("/v2/gift-cards/activities", { begin_time: from, end_time: window.end_time, sort_order: "ASC", limit: "100" }, "gift_card_activities"))
            activities.push(sanitizeActivity(a));
        } catch (e) {
          if (!(e instanceof MissingScopeError)) throw e; // connected before gift cards were read: no card links
        }
      }
      const links = giftCardLinks(activities);

      const events: RawEventInput[] = [];
      const sortedPayments = [...touched].map((id) => payments.get(id)!).sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));
      for (const p of sortedPayments) {
        const o = p.order_id ? orders.get(p.order_id) : undefined;
        const { tenderPaymentIds, ...order }: SqOrder & { tenderPaymentIds: string[] } = o ?? { id: "", tenderPaymentIds: [] };
        const orderPayments = (tenderPaymentIds.length ? tenderPaymentIds : [p.id]).map((id) => {
          const op = payments.get(id)!;
          return { id: op.id, created_at: op.created_at, status: op.status, amount: op.amount_money.amount };
        });
        const usedItems = Object.fromEntries(
          (order.line_items ?? []).map((l) => l.catalog_object_id).filter((v): v is string => !!v && !!items[v]).sort().map((v) => [v, items[v]!]),
        );
        const bundle: PaymentBundle = {
          kind: "payment", payment: p, order: o ? (order as SqOrder) : null, orderPayments,
          refunds: (p.refund_ids ?? []).map((rid) => refunds.get(rid)!).filter(Boolean).sort((a, b) => a.id.localeCompare(b.id)),
          items: usedItems,
        };
        const cards = links.forPayment(p.id, o ? (order as SqOrder) : null);
        if (cards) bundle.giftCards = cards; // left off when empty, so older raw events stay identical
        events.push({ source: SOURCE, externalId: `payment:${p.id}`, payload: bundle });
      }

      const payouts = [];
      for await (const p of api.pages<Record<string, unknown>>("/v2/payouts", { begin_time: window.begin_time, end_time: window.end_time, sort_order: "ASC", limit: "100" }, "payouts"))
        payouts.push(sanitizePayout(p));
      payouts.sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));
      for (const p of payouts) {
        const entries = [];
        for await (const e of api.pages<Record<string, unknown>>(`/v2/payouts/${p.id}/payout-entries`, { limit: "100" }, "payout_entries"))
          entries.push(sanitizeEntry(e));
        entries.sort((a, b) => a.id.localeCompare(b.id));
        const bundle: PayoutBundle = { kind: "payout", payout: p, entries };
        events.push({ source: SOURCE, externalId: `payout:${p.id}`, payload: bundle });
      }

      return { events, nextCursor: { since: end.toISOString() } satisfies Cursor, credentials: refreshed };
    },

    async handleSourceWebhook(request: InboundRequest) {
      const key = env.SQUARE_WEBHOOK_SIGNATURE_KEY;
      const signature = request.headers["x-square-hmacsha256-signature"];
      const url = env.SQUARE_WEBHOOK_URL || request.url;
      if (!key || !signature || !url || request.rawBody === undefined) throw new AdapterInputError("Missing webhook signature");
      const expected = createHmac("sha256", key).update(url + request.rawBody).digest();
      const got = Buffer.from(signature, "base64");
      if (got.length !== expected.length || !timingSafeEqual(got, expected)) throw new AdapterInputError("Bad webhook signature");
      const body = request.body as { merchant_id?: string; type?: string };
      if (!body.merchant_id) return null;
      const relevant = /^(payment|refund|payout|order|gift_card)\./.test(body.type ?? "");
      return { externalAccountRef: body.merchant_id, events: [], syncNow: relevant };
    },

    normalize(raw: RawEvent, ctx) {
      const b = raw.payload as PaymentBundle | PayoutBundle;
      if (b.kind === "payment") return normalizePayment(b, ctx);
      if (b.kind === "payout") return normalizePayout(b, ctx);
      throw new AdapterInputError(`Unknown record type in ${raw.externalId}`);
    },

    async disconnect(connection: Connection) {
      const c = connection.credentials as Partial<Credentials> | undefined;
      if (!c?.accessToken) return;
      await oauth(deps.fetch, env, "/oauth2/revoke", { client_id: env.SQUARE_APPLICATION_ID, access_token: c.accessToken });
    },
  };
}

export const squareAdapter = createSquareAdapter({ fetch: (...a) => fetch(...a), env: process.env as SquareEnv });
