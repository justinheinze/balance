// The one place the app learns which adapters exist. Everything outside
// src/adapters/ looks adapters up by key and talks to the Adapter interface.
import type { Adapter } from "@/core/adapter";
import { appleAdapter } from "./apple";
import { amazonSellerAdapter } from "./amazon-seller";
import { csvAdapter } from "./csv";
import { ebayAdapter } from "./ebay";
import { etsyAdapter } from "./etsy";
import { googlePlayAdapter } from "./google-play";
import { historyAdapter } from "./history";
import { kdpAdapter } from "./kdp";
import { manualAdapter } from "./manual";
import { mercariAdapter } from "./mercari";
import { paddleAdapter } from "./paddle";
import { plaidAdapter } from "./plaid";
import { poshmarkAdapter } from "./poshmark";
import { squareAdapter } from "./square";
import { stripeAdapter } from "./stripe";

const ADAPTERS: Record<string, Adapter> = {
  [manualAdapter.key]: manualAdapter,
  [csvAdapter.key]: csvAdapter,
  [historyAdapter.key]: historyAdapter,
  [squareAdapter.key]: squareAdapter,
  [plaidAdapter.key]: plaidAdapter,
  [appleAdapter.key]: appleAdapter,
  [googlePlayAdapter.key]: googlePlayAdapter,
  [stripeAdapter.key]: stripeAdapter,
  [paddleAdapter.key]: paddleAdapter,
  [poshmarkAdapter.key]: poshmarkAdapter,
  [ebayAdapter.key]: ebayAdapter,
  [etsyAdapter.key]: etsyAdapter,
  [mercariAdapter.key]: mercariAdapter,
  [amazonSellerAdapter.key]: amazonSellerAdapter,
  [kdpAdapter.key]: kdpAdapter,
};

export function getAdapter(key: string): Adapter {
  const a = ADAPTERS[key];
  if (!a) throw new Error(`No adapter registered for "${key}"`);
  return a;
}

export function listAdapters(): Adapter[] {
  return Object.values(ADAPTERS);
}
