import "server-only";
import { aiAdapters } from "@/adapters/ai";
import type { AiDeps } from "@/core/assistance";
import { ledger } from "./db";
import { secretKeys } from "./feeds";

/** What the assistance helpers need: the ledger, the encryption key and the AI providers. */
export function aiDeps(): AiDeps {
  return { ledger, keys: secretKeys(), adapters: aiAdapters() };
}
