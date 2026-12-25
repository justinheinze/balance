// Bank feed adapter (Plaid): bank and card transactions.
//
// connect()       makes a link token with a hosted sign-in page and sends the
//                 owner there; the bank login happens on the feed's site,
//                 never in this app.
// finishConnect() reads the finished session, trades the public token for
//                 an access token, and reports the bank and card accounts
//                 (nickname and last four only) for the ledger to create.
// sync()          pages through /transactions/sync from the stored cursor.
//                 Pending transactions are skipped (the posted version comes
//                 later with its own id); a changed transaction is a new raw
//                 event version for the same id.
// handleSourceWebhook() verifies the signed JWT and the body hash, then asks
//                 for a sync; the body is never trusted as data.

import { createHash, createPublicKey, verify } from "node:crypto";
import type { Adapter, BusinessContext, Connection, ConnectOptions, InboundRequest, RawEvent, RawEventInput, SourceAccount } from "@/core/adapter";
import { AdapterInputError, NeedsReauthError } from "@/core/adapter";
import type { CanonicalRecord } from "@/core/canonical";
import { maskDigits } from "@/core/mask";
import { parseAmount } from "@/core/money";

const SOURCE = "plaid";
const REAUTH_CODES = new Set(["ITEM_LOGIN_REQUIRED", "ACCESS_NOT_GRANTED", "ITEM_NOT_FOUND", "INVALID_ACCESS_TOKEN", "USER_PERMISSION_REVOKED", "ITEM_LOCKED"]);
const WEBHOOK_MAX_AGE_SECONDS = 5 * 60;

export interface PlaidEnv {
  PLAID_CLIENT_ID?: string;
  PLAID_SECRET?: string;
  PLAID_ENV?: string; // "sandbox" (default) or "production"
}

interface Credentials { accessToken: string; itemId: string }
interface Cursor { cursor: string }

/** A transaction as stored: only what bookkeeping needs. No location, no counterparty details. */
interface StoredTransaction {
  transaction_id: string;
  account_id: string;
  amount: number; // the feed's sign: positive = money out
  iso_currency_code: string | null;
  date: string;
  authorized_date?: string | null;
  name: string;
  merchant_name?: string | null;
  payment_channel?: string;
  category?: string | null; // the feed's own category, kept for later suggestions
}

export interface PlaidDeps {
  fetch: typeof fetch;
  env: PlaidEnv;
  now?: () => Date;
}

class PlaidApiError extends Error {
  constructor(message: string, readonly code: string) {
    super(message);
  }
}

const accountType = (type: string, subtype: string | null): SourceAccount["type"] | null =>
  type === "credit" ? "credit_card" : type === "depository" ? (subtype === "savings" ? "savings" : subtype === "checking" ? "checking" : "other") : null;

export function createPlaidAdapter(deps: PlaidDeps): Adapter {
  const env = deps.env;
  const now = deps.now ?? (() => new Date());
  const base = () => (env.PLAID_ENV === "production" ? "https://production.plaid.com" : "https://sandbox.plaid.com");
  const keyCache = new Map<string, JsonWebKey>();

  async function call<T>(path: string, body: Record<string, unknown>): Promise<T> {
    const res = await deps.fetch(base() + path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ client_id: env.PLAID_CLIENT_ID, secret: env.PLAID_SECRET, ...body }),
    });
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) {
      const code = String(data.error_code ?? "UNKNOWN");
      if (REAUTH_CODES.has(code)) throw new NeedsReauthError("The bank needs you to sign in again.");
      throw new PlaidApiError(`Bank feed request ${path} failed (${code})`, code);
    }
    return data as T;
  }

  function credentialsOf(connection: Connection): Credentials {
    const c = connection.credentials as Partial<Credentials> | undefined;
    if (!c?.accessToken || !c.itemId) throw new AdapterInputError("This connection has no stored authorization.");
    return c as Credentials;
  }

  function store(t: Record<string, any>): StoredTransaction {
    return {
      transaction_id: t.transaction_id, account_id: t.account_id, amount: t.amount, iso_currency_code: t.iso_currency_code ?? null,
      date: t.date, authorized_date: t.authorized_date ?? null, name: maskDigits(String(t.name ?? "")).slice(0, 500),
      merchant_name: t.merchant_name ? maskDigits(String(t.merchant_name)).slice(0, 120) : null,
      payment_channel: t.payment_channel, category: t.personal_finance_category?.detailed ?? null,
    };
  }

  return {
    key: SOURCE,
    displayName: "Plaid",
    docsPage: "bank-feed",
    capabilities: ["bank_transactions"],
    setup: {
      kind: "bank_feed",
      description: "Sign in to your bank or card through a secure page; transactions come in each day.",
      requiredEnv: ["PLAID_CLIENT_ID", "PLAID_SECRET"],
    },

    async connect(business: BusinessContext, options?: ConnectOptions) {
      if (!options) throw new AdapterInputError("Connecting needs a callback URL.");
      const done = new URL(options.redirectUri);
      done.searchParams.set("state", options.state);
      const res = await call<{ link_token: string; hosted_link_url?: string }>("/link/token/create", {
        client_name: "two pans",
        language: "en",
        country_codes: ["US"],
        user: { client_user_id: business.businessId },
        products: ["transactions"],
        transactions: { days_requested: 730 },
        ...(options.webhookUrl ? { webhook: options.webhookUrl } : {}),
        hosted_link: { completion_redirect_uri: done.href },
      });
      if (!res.hosted_link_url) throw new AdapterInputError("The bank feed didn't return a sign-in page.");
      return { redirectUrl: res.hosted_link_url, pending: { linkToken: res.link_token } };
    },

    async finishConnect(_params, pending) {
      const linkToken = (pending as { linkToken?: string } | undefined)?.linkToken;
      if (!linkToken) throw new AdapterInputError("Start connecting the bank again.");
      const session = await call<{ link_sessions?: any[] }>("/link/token/get", { link_token: linkToken });
      const results = (session.link_sessions ?? []).flatMap((s) => [
        ...(s.results?.item_add_results ?? []),
        ...(s.on_success ? [{ public_token: s.on_success.public_token, institution: s.on_success.metadata?.institution }] : []),
      ]);
      const added = results.find((r) => r.public_token);
      if (!added) throw new AdapterInputError("The bank sign-in wasn't finished. Try connecting again.");
      const exchanged = await call<{ access_token: string; item_id: string }>("/item/public_token/exchange", { public_token: added.public_token });
      const accts = await call<{ accounts: any[] }>("/accounts/get", { access_token: exchanged.access_token });
      const accounts: SourceAccount[] = [];
      for (const a of accts.accounts) {
        const type = accountType(a.type, a.subtype ?? null);
        if (!type) continue; // loans and investments aren't bookkeeping accounts here
        const nickname = maskDigits(String(a.name ?? "Account")).replace(/\d{5,}/g, "").trim().slice(0, 60) || "Account";
        accounts.push({ externalId: a.account_id, nickname, type, ...(a.mask && /^\d{4}$/.test(a.mask) ? { lastFour: a.mask } : {}) });
      }
      const bank = added.institution?.name ? String(added.institution.name).slice(0, 60) : null;
      return {
        credentials: { accessToken: exchanged.access_token, itemId: exchanged.item_id } satisfies Credentials,
        externalAccountRef: exchanged.item_id,
        displayName: bank ? `Bank feed · ${bank}` : "Bank feed",
        accounts,
      };
    },

    async sync(connection: Connection, cursor: unknown) {
      const creds = credentialsOf(connection);
      const start = (cursor as Cursor | null)?.cursor;
      for (let attempt = 0; attempt < 3; attempt++) {
        const byId = new Map<string, StoredTransaction>();
        let next = start;
        let restart = false;
        for (let page = 0; page < 200; page++) {
          let res: { added: any[]; modified: any[]; removed: any[]; next_cursor: string; has_more: boolean };
          try {
            res = await call("/transactions/sync", { access_token: creds.accessToken, count: 500, ...(next ? { cursor: next } : {}) });
          } catch (e) {
            // The feed changed mid-pagination: start this sync over from the stored cursor.
            if (e instanceof PlaidApiError && e.code === "TRANSACTIONS_SYNC_MUTATION_DURING_PAGINATION") { restart = true; break; }
            throw e;
          }
          for (const t of [...res.added, ...res.modified]) {
            if (t.pending) continue;
            byId.set(t.transaction_id, store(t));
          }
          // A removed posted transaction is rare (the bank reversed it); the
          // ledger keeps its record and a person can void it.
          next = res.next_cursor;
          if (!res.has_more) break;
        }
        if (restart) continue;
        const events: RawEventInput[] = [...byId.values()]
          .sort((a, b) => a.date.localeCompare(b.date) || a.transaction_id.localeCompare(b.transaction_id))
          .map((t) => ({ source: SOURCE, externalId: t.transaction_id, payload: t }));
        return { events, nextCursor: next ? ({ cursor: next } satisfies Cursor) : null };
      }
      throw new AdapterInputError("The bank feed kept changing while syncing. Try again in a few minutes.");
    },

    async handleSourceWebhook(request: InboundRequest) {
      const jwt = request.headers["plaid-verification"];
      if (!jwt || request.rawBody === undefined) throw new AdapterInputError("Missing webhook signature");
      const [h, p, s] = jwt.split(".");
      if (!h || !p || !s) throw new AdapterInputError("Bad webhook signature");
      const header = JSON.parse(Buffer.from(h, "base64url").toString("utf8")) as { alg?: string; kid?: string };
      if (header.alg !== "ES256" || !header.kid) throw new AdapterInputError("Bad webhook signature");
      let jwk = keyCache.get(header.kid);
      if (!jwk) {
        const res = await call<{ key: JsonWebKey }>("/webhook_verification_key/get", { key_id: header.kid });
        jwk = res.key;
        keyCache.set(header.kid, jwk);
      }
      const ok = verify("sha256", Buffer.from(`${h}.${p}`), { key: createPublicKey({ key: jwk, format: "jwk" }), dsaEncoding: "ieee-p1363" }, Buffer.from(s, "base64url"));
      if (!ok) throw new AdapterInputError("Bad webhook signature");
      const claims = JSON.parse(Buffer.from(p, "base64url").toString("utf8")) as { iat?: number; request_body_sha256?: string };
      const age = now().getTime() / 1000 - (claims.iat ?? 0);
      if (age > WEBHOOK_MAX_AGE_SECONDS || age < -60) throw new AdapterInputError("Stale webhook signature");
      const hash = createHash("sha256").update(request.rawBody).digest("hex");
      if (claims.request_body_sha256 !== hash) throw new AdapterInputError("Webhook signature doesn't match the body");
      const body = request.body as { webhook_type?: string; item_id?: string };
      if (!body.item_id) return null;
      return { externalAccountRef: body.item_id, events: [], syncNow: body.webhook_type === "TRANSACTIONS" || body.webhook_type === "ITEM" };
    },

    normalize(raw: RawEvent, ctx): CanonicalRecord[] {
      const t = raw.payload as StoredTransaction;
      const accountMap = (ctx.connection.settings.accountMap ?? {}) as Record<string, string>;
      const accountId = accountMap[t.account_id];
      if (!accountId) throw new AdapterInputError("This transaction is for a bank account that isn't linked to the business. Reconnect the bank to add it.");
      if (t.iso_currency_code && t.iso_currency_code !== ctx.currency)
        throw new AdapterInputError(`This transaction is in ${t.iso_currency_code}, not ${ctx.currency}.`);
      const outflow = parseAmount(Number(t.amount).toFixed(2), ctx.currency);
      if (outflow === 0) return [];
      return [{
        type: "bank_transaction",
        externalId: t.transaction_id,
        accountId,
        postedOn: t.date,
        amountMinor: -outflow,
        description: maskDigits(t.name || t.merchant_name || "Bank transaction").slice(0, 500),
      }];
    },

    async disconnect(connection: Connection) {
      const c = connection.credentials as Partial<Credentials> | undefined;
      if (c?.accessToken) await call("/item/remove", { access_token: c.accessToken });
    },
  };
}

export const plaidAdapter = createPlaidAdapter({ fetch: (...a) => fetch(...a), env: process.env as PlaidEnv });
