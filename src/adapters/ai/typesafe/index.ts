// Jev, TypeSafe's "System One" model, for the "choose" capability: it picks
// one option per question and returns calibrated probabilities instead of
// writing text. two pans uses it where it needs a decision (which category,
// which column, which number is the total) and acts on the confidence.
//
// HTTP API: POST https://api.typesafe.ai/v1/systemone (docs.typesafe.ai).
// The model is pinned to a version, not the "jev-latest" alias, so confidence
// thresholds don't shift under us when a new release ships. Images are not
// used: TypeSafe labels them not yet ready for production.
// Pricing (docs.typesafe.ai/models, Nov 2026): $0.042 per million input
// tokens; output tokens are free.

import { z } from "zod";
import {
  AiError, checkChooseResult, type AiAdapter, type ChooseRequest, type ChooseResult,
} from "@/core/assist";

export const JEV_MODEL = "jev-1.14.0";
const API = "https://api.typesafe.ai/v1";
const INPUT_MICROS_PER_TOKEN = 0.042; // $0.042 per million tokens

const ChoiceAnswer = z.object({
  type: z.literal("choice"),
  choice: z.string(),
  confidence: z.number().min(0).max(1),
  probabilities: z.record(z.string(), z.number().min(0).max(1)),
});
const Response = z.object({
  model: z.string(),
  answers: z.record(z.string(), ChoiceAnswer),
  usage: z.object({ input_tokens: z.number().int().nonnegative(), output_tokens: z.number().int().nonnegative() }),
});

type Fetch = typeof fetch;

export function typesafeAdapter(fetchImpl: Fetch = (...a) => fetch(...a)): AiAdapter {
  async function call(apiKey: string, path: string, init: RequestInit): Promise<Response> {
    let res: Response;
    try {
      res = await fetchImpl(`${API}${path}`, {
        ...init,
        headers: { ...(init.headers as Record<string, string>), Authorization: `Bearer ${apiKey}` },
        signal: AbortSignal.timeout(30_000),
      });
    } catch {
      throw new AiError("unavailable", "TypeSafe didn't answer.");
    }
    if (res.status === 401 || res.status === 403) throw new AiError("bad_key", "TypeSafe refused the key.");
    if (res.status === 429) throw new AiError("rate_limited", "TypeSafe is rate limiting this key.");
    if (res.status === 413) throw new AiError("too_large", "The request was too large for TypeSafe.");
    if (!res.ok) throw new AiError("unavailable", `TypeSafe returned ${res.status}.`);
    return res;
  }

  return {
    key: "typesafe",
    label: "TypeSafe (Jev)",
    description: "Picks categories, import columns and receipt totals, with a confidence for each.",
    capabilities: ["choose"],
    keyUrl: "https://console.typesafe.ai",

    async checkKey(apiKey) {
      await call(apiKey, "/models", { method: "GET" });
    },

    async choose(apiKey, req: ChooseRequest): Promise<ChooseResult> {
      const body = {
        model: JEV_MODEL,
        state: req.state,
        questions: Object.fromEntries(
          Object.entries(req.questions).map(([id, q]) => [id, { type: "choice", instructions: q.instructions, criteria: q.options }]),
        ),
      };
      const res = await call(apiKey, "/systemone", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const parsed = Response.safeParse(await res.json().catch(() => null));
      if (!parsed.success) throw new AiError("bad_output", "TypeSafe's answer wasn't in the expected shape.");
      const p = parsed.data;
      const usage = {
        model: p.model,
        inputTokens: p.usage.input_tokens,
        outputTokens: p.usage.output_tokens,
        costMicros: Math.ceil(p.usage.input_tokens * INPUT_MICROS_PER_TOKEN),
      };
      return checkChooseResult(req, {
        answers: Object.fromEntries(Object.entries(p.answers).map(([id, a]) => [id, { choice: a.choice, confidence: a.confidence, probabilities: a.probabilities }])),
        usage,
      });
    },
  };
}
