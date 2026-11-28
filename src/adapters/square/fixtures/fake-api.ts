// A stand-in for the processor's API, serving the sandbox-shaped JSON in
// ./api. Fake data only: made-up ids, a made-up business, test card numbers'
// last four digits. Records every request so tests can check what was sent.

import fs from "node:fs";
import path from "node:path";

const dir = path.join(__dirname, "api");
const load = (name: string) => JSON.parse(fs.readFileSync(path.join(dir, name), "utf8"));

export interface FakeCall { method: string; path: string; query: URLSearchParams; body: unknown; headers: Record<string, string> }

export function fakeSquareApi(opts: { unauthorized?: boolean; extraRefunds?: unknown[]; merchantId?: string; noGiftCardScope?: boolean } = {}) {
  const calls: FakeCall[] = [];
  const fetchFn = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const method = (init?.method ?? "GET").toUpperCase();
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    const headers = (() => { const h: Record<string, string> = {}; new Headers(init?.headers as HeadersInit | undefined).forEach((v, k) => { h[k] = v; }); return h; })();
    calls.push({ method, path: url.pathname, query: url.searchParams, body, headers });
    const json = (status: number, data: unknown) =>
      new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });

    if (opts.unauthorized && url.pathname.startsWith("/v2/"))
      return json(401, { errors: [{ category: "AUTHENTICATION_ERROR", code: "UNAUTHORIZED", detail: "This request could not be authorized." }] });

    const route = `${method} ${url.pathname}`;
    switch (true) {
      case route === "GET /v2/payments":
        return json(200, load(url.searchParams.get("cursor") === "page-2" ? "payments.page2.json" : "payments.page1.json"));
      case route.startsWith("GET /v2/payments/"): {
        const id = url.pathname.split("/").pop();
        const all = [...load("payments.page1.json").payments, ...load("payments.page2.json").payments];
        const p = all.find((x: { id: string }) => x.id === id);
        return p ? json(200, { payment: p }) : json(404, { errors: [{ code: "NOT_FOUND" }] });
      }
      case route === "GET /v2/refunds":
        return json(200, { refunds: [...load("refunds.json").refunds, ...(opts.extraRefunds ?? [])] });
      case route.startsWith("GET /v2/refunds/"): {
        const id = url.pathname.split("/").pop();
        const r = [...load("refunds.json").refunds, ...(opts.extraRefunds ?? [])].find((x: { id: string }) => x.id === id);
        return r ? json(200, { refund: r }) : json(404, { errors: [{ code: "NOT_FOUND" }] });
      }
      case route === "POST /v2/orders/batch-retrieve": {
        const ids = new Set((body as { order_ids: string[] }).order_ids);
        return json(200, { orders: load("orders.json").orders.filter((o: { id: string }) => ids.has(o.id)) });
      }
      case route === "POST /v2/catalog/batch-retrieve":
        return json(200, load("catalog.json"));
      case route === "GET /v2/payouts":
        return json(200, load("payouts.json"));
      case /^GET \/v2\/payouts\/[^/]+\/payout-entries$/.test(route):
        return json(200, load(`payout-entries.${url.pathname.split("/")[3]}.json`));
      case route === "GET /v2/gift-cards/activities":
        if (opts.noGiftCardScope) return json(403, { errors: [{ category: "AUTHENTICATION_ERROR", code: "INSUFFICIENT_SCOPES" }] });
        return json(200, load("gift-card-activities.json"));
      case route === "GET /v2/merchants/me":
        return json(200, load("merchant.json"));
      case route === "POST /oauth2/token":
        return json(200, { ...load("oauth-token.json"), ...(opts.merchantId ? { merchant_id: opts.merchantId } : {}) });
      case route === "POST /oauth2/revoke":
        return json(200, { success: true });
      default:
        return json(404, { errors: [{ code: "NOT_FOUND", detail: route }] });
    }
  };
  return { fetch: fetchFn as typeof fetch, calls };
}

export const FAKE_ENV = {
  SQUARE_APPLICATION_ID: "sandbox-sq0idb-FAKEAPPID",
  SQUARE_APPLICATION_SECRET: "sandbox-sq0csb-FAKESECRET",
  SQUARE_ENVIRONMENT: "sandbox",
  SQUARE_WEBHOOK_SIGNATURE_KEY: "fake-webhook-signature-key",
};

export const FAKE_CREDENTIALS = {
  accessToken: "EAAAFAKEACCESSTOKEN",
  refreshToken: "EQAAFAKEREFRESHTOKEN",
  expiresAt: "2026-12-27T00:00:00Z",
  merchantId: "MFAKEMERCHANT1",
};

/** Settings saved on the connection: which catalog items are retail products. */
export const FAKE_SETTINGS = { productItemIds: ["IFAKEOIL"] };
