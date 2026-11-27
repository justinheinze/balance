// The one place the app learns which AI providers exist. Core code receives
// this list and asks for a capability; it never names a provider.
import type { AiAdapter } from "@/core/assist";
import { anthropicAdapter } from "./anthropic";
import { typesafeAdapter } from "./typesafe";

// Order is preference: when two providers can do the same job, the first
// one with a key is used.
let cached: AiAdapter[] | undefined;
export function aiAdapters(): AiAdapter[] {
  return (cached ??= [typesafeAdapter(), anthropicAdapter()]);
}
