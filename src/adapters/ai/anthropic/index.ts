// Claude, through Anthropic's Messages API, for the "extract" capabilities:
// filling a JSON schema from redacted text, or from a receipt photo when the
// owner has allowed photos. Answering questions about the books (a later PR)
// will also use it.
//
// Models: Claude Haiku 5.5 for routine extraction, Claude Sonnet 5.5 when the
// small model fell short. Output is constrained with structured outputs and
// validated again by the caller.
// Pricing (Anthropic list prices, Nov 2026), per million tokens:
//   Haiku 5.5  $0.10 in / $0.50 out    Sonnet 5.5  $2 in / $10 out

import Anthropic from "@anthropic-ai/sdk";
import { AiError, type AiAdapter, type ExtractRequest, type ExtractResult } from "@/core/assist";

export const MODELS = {
  small: { id: "claude-haiku-5-5", inMicros: 0.1, outMicros: 0.5 },
  large: { id: "claude-sonnet-5-5", inMicros: 2, outMicros: 10 },
} as const;

/** The slice of the SDK client this adapter uses, so tests can pass a fake. */
export interface MessagesClient {
  messages: { create(params: Anthropic.MessageCreateParamsNonStreaming): Promise<Anthropic.Message> };
  models: { retrieve(id: string): Promise<unknown> };
}

const defaultClient = (apiKey: string): MessagesClient => new Anthropic({ apiKey, maxRetries: 2, timeout: 60_000 });

function mapError(e: unknown): AiError {
  if (e instanceof AiError) return e;
  if (e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError) {
    return new AiError("bad_key", "Anthropic refused the key.");
  }
  if (e instanceof Anthropic.RateLimitError) return new AiError("rate_limited", "Anthropic is rate limiting this key.");
  if (e instanceof Anthropic.BadRequestError) return new AiError("too_large", "Anthropic couldn't take this request.");
  return new AiError("unavailable", "Anthropic didn't answer.");
}

export function anthropicAdapter(clientFor: (apiKey: string) => MessagesClient = defaultClient): AiAdapter {
  return {
    key: "anthropic",
    label: "Anthropic (Claude)",
    description: "Reads receipts that need a closer look, and will answer questions about your books.",
    capabilities: ["extract", "extract_image"],
    keyUrl: "https://platform.claude.com/settings/keys",

    async checkKey(apiKey) {
      try {
        await clientFor(apiKey).models.retrieve(MODELS.small.id);
      } catch (e) {
        throw mapError(e);
      }
    },

    async extract(apiKey, req: ExtractRequest): Promise<ExtractResult> {
      const model = MODELS[req.size ?? "small"];
      const content: Anthropic.ContentBlockParam[] = [];
      if (req.image) {
        content.push({ type: "image", source: { type: "base64", media_type: req.image.mediaType, data: req.image.data.toString("base64") } });
      }
      content.push({ type: "text", text: req.text ?? "Read the image." });
      let msg: Anthropic.Message;
      try {
        msg = await clientFor(apiKey).messages.create({
          model: model.id,
          max_tokens: 4096,
          system: req.instructions,
          messages: [{ role: "user", content }],
          output_config: { effort: "low", format: { type: "json_schema", schema: req.schema } },
        });
      } catch (e) {
        throw mapError(e);
      }
      const usage = {
        model: msg.model,
        inputTokens: msg.usage.input_tokens + (msg.usage.cache_read_input_tokens ?? 0) + (msg.usage.cache_creation_input_tokens ?? 0),
        outputTokens: msg.usage.output_tokens,
        costMicros: Math.ceil(msg.usage.input_tokens * model.inMicros + msg.usage.output_tokens * model.outMicros),
      };
      if (msg.stop_reason === "refusal") throw new AiError("refused", "Claude declined this one.", usage);
      if (msg.stop_reason === "max_tokens") throw new AiError("bad_output", "Claude's answer was cut off.", usage);
      const text = msg.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("");
      try {
        return { value: JSON.parse(text), usage };
      } catch {
        throw new AiError("bad_output", "Claude's answer wasn't valid JSON.", usage);
      }
    },
  };
}
