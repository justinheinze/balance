// A stand-in for the bank feed's API, serving the sandbox-shaped JSON in
// ./api. Fake data only: the sandbox's made-up bank, made-up ids.

import fs from "node:fs";
import path from "node:path";

const dir = path.join(__dirname, "api");
const load = (name: string) => JSON.parse(fs.readFileSync(path.join(dir, name), "utf8"));

export interface FakeCall { path: string; body: Record<string, unknown> }

export function fakePlaidApi(opts: { loginRequired?: boolean; verificationKey?: JsonWebKey & { kid?: string }; itemId?: string } = {}) {
  const calls: FakeCall[] = [];
  const fetchFn = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    calls.push({ path: url.pathname, body });
    const json = (status: number, data: unknown) => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });
    if (body.client_id !== "fake-client-id" || body.secret !== "fake-secret")
      return json(400, { error_type: "INVALID_INPUT", error_code: "INVALID_API_KEYS", error_message: "invalid client_id or secret" });
    if (opts.loginRequired && url.pathname === "/transactions/sync")
      return json(400, { error_type: "ITEM_ERROR", error_code: "ITEM_LOGIN_REQUIRED", error_message: "the login details of this item have changed" });
    switch (url.pathname) {
      case "/link/token/create": return json(200, load("link-token-create.json"));
      case "/link/token/get": return json(200, load("link-token-get.json"));
      case "/item/public_token/exchange": return json(200, { ...load("item-public-token-exchange.json"), ...(opts.itemId ? { item_id: opts.itemId } : {}) });
      case "/accounts/get": return json(200, load("accounts-get.json"));
      case "/transactions/sync":
        return json(200, load(
          body.cursor === "cursor-page-2" ? "transactions-sync.page2.json"
            : body.cursor === "cursor-final" ? "transactions-sync.empty.json" : "transactions-sync.page1.json",
        ));
      case "/item/remove": return json(200, { request_id: "req-fake-remove" });
      case "/webhook_verification_key/get":
        return opts.verificationKey ? json(200, { key: opts.verificationKey, request_id: "req-fake-key" })
          : json(400, { error_code: "INVALID_WEBHOOK_VERIFICATION_KEY_ID" });
      default: return json(404, { error_code: "NOT_FOUND" });
    }
  };
  return { fetch: fetchFn as typeof fetch, calls };
}

export const FAKE_ENV = { PLAID_CLIENT_ID: "fake-client-id", PLAID_SECRET: "fake-secret", PLAID_ENV: "sandbox" };
export const FAKE_CREDENTIALS = { accessToken: "access-sandbox-FAKE-ACCESS", itemId: "item_FAKEITEM01" };
export const CHECKING = "acc_FAKECHECKING01";
export const CARD = "acc_FAKECARD0001";
