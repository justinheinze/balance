// A small client for the parts of the card processor's REST API this
// adapter reads. Plain fetch, no SDK. Tokens go in the Authorization header
// only, never in a URL, and error messages never include them.

import { NeedsReauthError } from "@/core/adapter";

// Pinned so a change at the source can't silently change payload shapes.
export const API_VERSION = "2025-01-23";

export interface SquareEnv {
  SQUARE_APPLICATION_ID?: string;
  SQUARE_APPLICATION_SECRET?: string;
  SQUARE_ENVIRONMENT?: string; // "sandbox" (default) or "production"
  SQUARE_WEBHOOK_SIGNATURE_KEY?: string;
  /** The exact notification URL registered with the source, if it differs from what the server sees. */
  SQUARE_WEBHOOK_URL?: string;
}

export const baseUrl = (env: SquareEnv) =>
  env.SQUARE_ENVIRONMENT === "production" ? "https://connect.squareup.com" : "https://connect.squareupsandbox.com";

export class SquareApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

export interface Money { amount: number; currency: string }

/** The connection works but wasn't granted a permission this call needs (connected before it was asked for). */
export class MissingScopeError extends NeedsReauthError {}

export class SquareClient {
  constructor(
    private readonly fetchFn: typeof fetch,
    private readonly env: SquareEnv,
    private readonly accessToken: string,
  ) {}

  async get<T>(path: string, query: Record<string, string | undefined> = {}): Promise<T> {
    const u = new URL(baseUrl(this.env) + path);
    for (const [k, v] of Object.entries(query)) if (v !== undefined) u.searchParams.set(k, v);
    return this.send<T>(u, { method: "GET" });
  }

  async post<T>(path: string, body: unknown): Promise<T> {
    return this.send<T>(new URL(baseUrl(this.env) + path), { method: "POST", body: JSON.stringify(body) });
  }

  /** Follows `cursor` until the list ends. */
  async *pages<T>(path: string, query: Record<string, string | undefined>, key: string): AsyncGenerator<T> {
    let cursor: string | undefined;
    for (let page = 0; page < 500; page++) {
      const res = await this.get<Record<string, unknown>>(path, { ...query, cursor });
      for (const item of (res[key] as T[] | undefined) ?? []) yield item;
      cursor = res.cursor as string | undefined;
      if (!cursor) return;
    }
    throw new SquareApiError(`Too many pages from ${path}`, 0);
  }

  private async send<T>(u: URL, init: RequestInit): Promise<T> {
    const res = await this.fetchFn(u.href, {
      ...init,
      headers: {
        authorization: `Bearer ${this.accessToken}`,
        "square-version": API_VERSION,
        "content-type": "application/json",
        accept: "application/json",
      },
    });
    if (res.status === 401) throw new NeedsReauthError("The card processor rejected the stored authorization.");
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { errors?: { code?: string; category?: string }[] };
      const code = body.errors?.[0]?.code ?? "UNKNOWN";
      if (res.status === 403 && code === "INSUFFICIENT_SCOPES")
        throw new MissingScopeError("The card processor needs more permissions. Reconnect to grant them.");
      throw new SquareApiError(`Card processor request ${u.pathname} failed (${res.status} ${code})`, res.status);
    }
    return (await res.json()) as T;
  }
}

/** Calls the OAuth endpoints, which authenticate with the app's own id and secret, not a merchant token. */
export async function oauth<T>(fetchFn: typeof fetch, env: SquareEnv, path: "/oauth2/token" | "/oauth2/revoke", body: object): Promise<T> {
  const res = await fetchFn(baseUrl(env) + path, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "square-version": API_VERSION,
      ...(path === "/oauth2/revoke" ? { authorization: `Client ${env.SQUARE_APPLICATION_SECRET}` } : {}),
    },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    if (res.status === 401) throw new NeedsReauthError("The card processor rejected the authorization.");
    throw new SquareApiError(`Card processor sign-in failed (${res.status})`, res.status);
  }
  return (await res.json()) as T;
}
