// The AI adapter contract. Like the source adapters, only modules under
// src/adapters/ implement this or know which provider they talk to. Core code
// asks for a capability ("choose", "extract") and never for a provider.
//
// Two rules from the brief hold for every call:
// - Inputs are redacted first (src/core/redact.ts): descriptions, amounts and
//   categories only, no client names or account identifiers.
// - Outputs are suggestions. They are validated here, stored as
//   ai_suggestions, and reach the ledger only when a person accepts them.
//   Totals always come from the database, never from a model.

export const AI_CAPABILITIES = [
  // Pick one option per question, with calibrated probabilities.
  "choose",
  // Fill a JSON schema from text, and from an image if the adapter supports it.
  "extract",
  "extract_image",
] as const;
export type AiCapability = (typeof AI_CAPABILITIES)[number];

/** What a call cost. Cost is in millionths of a US dollar. */
export interface AiUsage {
  model: string;
  inputTokens: number;
  outputTokens: number;
  costMicros: number;
}

export interface ChoiceQuestion {
  instructions: string;
  /** Option key -> what the option means. Keys come back as the answer. */
  options: Record<string, string>;
}

export interface ChooseRequest {
  /** What the questions are about. Already redacted. */
  state: unknown;
  questions: Record<string, ChoiceQuestion>;
}

export interface ChoiceAnswer {
  choice: string;
  /** 0 to 1. High when the probability is on one option. */
  confidence: number;
  probabilities: Record<string, number>;
}

export interface ChooseResult {
  answers: Record<string, ChoiceAnswer>;
  usage: AiUsage;
}

export interface ExtractImage {
  mediaType: "image/jpeg" | "image/png" | "image/webp";
  data: Buffer;
}

export interface ExtractRequest {
  /** What to pull out and the rules for it. */
  instructions: string;
  /** Already redacted. */
  text?: string;
  image?: ExtractImage;
  /** JSON Schema of the result. The result is validated again by the caller. */
  schema: Record<string, unknown>;
  /** "small" for routine extraction; "large" when the small model fell short. */
  size?: "small" | "large";
}

export interface ExtractResult {
  value: unknown;
  usage: AiUsage;
}

export interface AiAdapter {
  /** Lowercase, matches ai_keys.adapter_key. */
  key: string;
  /** What the owner sees in Settings. */
  label: string;
  /** One line on what this provider is used for. */
  description: string;
  capabilities: readonly AiCapability[];
  /** Where the owner creates a key. */
  keyUrl: string;
  /** Checks a key without spending more than a token or two. */
  checkKey(apiKey: string): Promise<void>;
  choose?(apiKey: string, req: ChooseRequest): Promise<ChooseResult>;
  extract?(apiKey: string, req: ExtractRequest): Promise<ExtractResult>;
}

export type AiErrorCode = "bad_key" | "rate_limited" | "unavailable" | "refused" | "bad_output" | "too_large";

/** A failed model call. The message is safe to show; it never includes the key. */
export class AiError extends Error {
  constructor(readonly code: AiErrorCode, message: string, readonly usage?: AiUsage) {
    super(message);
  }
}

export const AI_ERROR_MESSAGES: Record<AiErrorCode, string> = {
  bad_key: "The key was refused. Check it in Settings, Assistance.",
  rate_limited: "The provider is busy. Try again in a minute.",
  unavailable: "The provider didn't answer. Try again later.",
  refused: "The provider declined this one.",
  bad_output: "The answer didn't make sense, so it was dropped.",
  too_large: "That's too large to send.",
};

/** Checks a choose() answer covers every question with a known option. */
export function checkChooseResult(req: ChooseRequest, res: ChooseResult): ChooseResult {
  for (const [id, q] of Object.entries(req.questions)) {
    const a = res.answers[id];
    if (!a || !(a.choice in q.options) || !(a.confidence >= 0 && a.confidence <= 1)) {
      throw new AiError("bad_output", `No usable answer for "${id}".`, res.usage);
    }
  }
  return res;
}

/** The helpers a business can turn on, the profile column that holds each switch, and the capability each needs. */
export const AI_FEATURES = {
  receipts: { column: "ai_receipts", label: "Read receipts", needs: "choose", help: "Fill in an expense from a receipt photo. The photo is read on Balance's side and only its text is sent." },
  categories: { column: "ai_categories", label: "Suggest categories", needs: "choose", help: "Suggest a category for bank lines no rule catches. You accept each one." },
  import_mapping: { column: "ai_import_mapping", label: "Guess import columns", needs: "choose", help: "Guess which column is which when you import a new kind of CSV. You check it before importing." },
  questions: { column: "ai_questions", label: "Answer questions about your books", needs: "extract", help: "Ask in plain words on the Reports page. Answers show the report rows behind them." },
} as const satisfies Record<string, { column: string; label: string; needs: AiCapability; help: string }>;
export type AiFeature = keyof typeof AI_FEATURES;
export const AI_FEATURE_KEYS = Object.keys(AI_FEATURES) as AiFeature[];

/**
 * Reads the text of a receipt on Balance's own servers, before anything is
 * sent anywhere. Implemented under src/adapters/ (an OCR engine for photos,
 * a text layer reader for PDFs).
 */
export interface TextReader {
  /** Content types it can read. */
  types: readonly string[];
  /** The text, top to bottom. Confidence is 0 to 1 for photos, null when the file had a text layer. */
  read(file: { data: Buffer; contentType: string }): Promise<{ text: string; confidence: number | null }>;
}
