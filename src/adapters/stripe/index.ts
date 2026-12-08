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
const Cursor = z.object({ since: z.number().int() });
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
      throw new AdapterInputError("This key can't read everything balance needs. Give it Read access to Balance, Charges, Refunds and Payouts.");
    if (!res.ok) throw new Error(`Stripe answered ${res.status}. Try again later.`);
    return (await res.json()) as T;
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

/** A balance transaction, keeping only what the books need. */
function movementOf(bt: any): Movement {
  const src = bt.source;
  const card = src?.payment_method_details?.card;
  return Movement.parse({
    id: bt.id, type: String(bt.type), amount: bt.amount, fee: bt.fee ?? 0, net: bt.net, currency: String(bt.currency).toUpperCase(),
    created: bt.created, sourceId: idOf(src) ?? bt.id,
    chargeId: typeof src === "object" && src?.object === "refund" ? idOf(src.charge) : undefined,
    invoice: typeof src === "object" && src?.object === "charge" ? Boolean(src.invoice) : undefined,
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
    capabilities: ["payments", "refunds", "fees", "payouts"],
    setup: {
      kind: "card_processor",
      description: "Payments, refunds, processing fees and payouts come in on their own, read with a key you make in Stripe.",
      requiredEnv: [],
      keyFields: [
        {
          name: "apiKey", label: "Restricted key", secret: true,
          hint: "In Stripe, open Developers, then API keys, and create a restricted key. Give it Read access to Balance, Charges, Refunds and Payouts and nothing else, then paste it here. It starts with rk_live_.",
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

      const events: RawEventInput[] = [];
      for await (const bt of api.list("/v1/balance_transactions", { ...window, "expand[]": "data.source" })) {
        if (SKIP.has(String(bt.type))) continue;
        const m = movementOf(bt);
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
      return { events, nextCursor: { since: end } };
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
