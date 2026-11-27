import "server-only";
import { headers } from "next/headers";
import { getAdapter } from "@/adapters/registry";
import { manualAdapter } from "@/adapters/manual";
import type { SecretKey } from "@/core/connections";
import { manualConnection } from "@/core/ledger";
import { ledger } from "./db";

// CONNECTION_SECRETS_KEY: 32 random bytes, base64. Encrypts source
// credentials before they are stored. Set in Vercel; never in the database.
export function secretKeys(): SecretKey[] {
  const raw = process.env.CONNECTION_SECRETS_KEY;
  if (!raw) throw new Error("CONNECTION_SECRETS_KEY is not set, so connections can't store credentials.");
  const key = Buffer.from(raw, "base64");
  if (key.length !== 32) throw new Error("CONNECTION_SECRETS_KEY must be 32 bytes, base64-encoded.");
  return [{ id: "k1", key }];
}

export function feedDeps(businessId: string) {
  return {
    ledger,
    keys: secretKeys(),
    adapterFor: getAdapter,
    entry: { adapter: manualAdapter, connection: manualConnection(businessId) },
  };
}

/** The app's public origin, for callback and webhook URLs. */
export async function appOrigin(): Promise<string> {
  if (process.env.APP_URL) return process.env.APP_URL.replace(/\/$/, "");
  const h = await headers();
  const host = h.get("x-forwarded-host") ?? h.get("host");
  const proto = h.get("x-forwarded-proto") ?? "https";
  if (!host) throw new Error("Can't tell the app's address; set APP_URL.");
  return `${proto}://${host}`;
}

/** Remembers which business a connect flow belongs to while the owner is at the source. */
export const CONNECT_COOKIE = "balance_connect";
