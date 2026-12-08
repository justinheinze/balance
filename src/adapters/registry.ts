// The one place the app learns which adapters exist. Everything outside
// src/adapters/ looks adapters up by key and talks to the Adapter interface.
import type { Adapter } from "@/core/adapter";
import { appleAdapter } from "./apple";
import { csvAdapter } from "./csv";
import { googlePlayAdapter } from "./google-play";
import { historyAdapter } from "./history";
import { manualAdapter } from "./manual";
import { paddleAdapter } from "./paddle";
import { plaidAdapter } from "./plaid";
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
};

export function getAdapter(key: string): Adapter {
  const a = ADAPTERS[key];
  if (!a) throw new Error(`No adapter registered for "${key}"`);
  return a;
}

export function listAdapters(): Adapter[] {
  return Object.values(ADAPTERS);
}
