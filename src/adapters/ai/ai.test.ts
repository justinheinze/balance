// AI adapters against recorded, fake-data responses. No network and no real keys.
import { describe, expect, it } from "vitest";
import Anthropic from "@anthropic-ai/sdk";
import { AiError } from "@/core/assist";
import { anthropicAdapter, type MessagesClient } from "./anthropic";
import { JEV_MODEL, typesafeAdapter } from "./typesafe";
import choiceResponse from "./typesafe/fixtures/choice-response.json";

const FAKE_KEY = "ts-test-not-a-real-key-0000";

const question = {
  state: { description: "SPOTLESS LINEN SVC 1105", amount: "84.20", direction: "out" },
  questions: {
    category: {
      instructions: "Which expense category does this bank line belong to?",
      options: { laundry: "Laundry and linen service", supplies: "Massage supplies", rent: "Rent" },
    },
  },
};

function fakeFetch(status: number, body: unknown) {
  const calls: { url: string; init: RequestInit }[] = [];
  const f = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  }) as unknown as typeof fetch;
  return { f, calls };
}

describe("typesafe adapter", () => {
  it("sends Choice questions to the pinned model and returns answers with cost", async () => {
    const { f, calls } = fakeFetch(200, choiceResponse);
    const res = await typesafeAdapter(f).choose!(FAKE_KEY, question);
    expect(res.answers.category).toEqual({ choice: "laundry", confidence: 0.91, probabilities: { laundry: 0.95, supplies: 0.04, rent: 0.01 } });
    expect(res.usage).toEqual({ model: "jev-1.14.0", inputTokens: 412, outputTokens: 30, costMicros: 18 });
    const sent = JSON.parse(String(calls[0]!.init.body));
    expect(sent.model).toBe(JEV_MODEL);
    expect(sent.questions.category).toEqual({ type: "choice", instructions: question.questions.category.instructions, criteria: question.questions.category.options });
    expect((calls[0]!.init.headers as Record<string, string>).Authorization).toBe(`Bearer ${FAKE_KEY}`);
  });

  it("rejects an answer that isn't one of the options", async () => {
    const bad = structuredClone(choiceResponse);
    bad.answers.category.choice = "groceries";
    const { f } = fakeFetch(200, bad);
    await expect(typesafeAdapter(f).choose!(FAKE_KEY, question)).rejects.toMatchObject({ code: "bad_output" });
  });

  it("maps refused keys and rate limits, without echoing the key", async () => {
    const e401 = await typesafeAdapter(fakeFetch(401, {}).f).choose!(FAKE_KEY, question).catch((e) => e);
    expect(e401).toBeInstanceOf(AiError);
    expect(e401.code).toBe("bad_key");
    expect(e401.message).not.toContain(FAKE_KEY);
    await expect(typesafeAdapter(fakeFetch(429, {}).f).checkKey(FAKE_KEY)).rejects.toMatchObject({ code: "rate_limited" });
  });
});

function fakeClaude(reply: Partial<Anthropic.Message> | Error) {
  const sent: Anthropic.MessageCreateParamsNonStreaming[] = [];
  const client: MessagesClient = {
    messages: {
      async create(p) {
        sent.push(p);
        if (reply instanceof Error) throw reply;
        return {
          id: "msg_fake", type: "message", role: "assistant", model: p.model, stop_reason: "end_turn", stop_sequence: null,
          content: [], usage: { input_tokens: 1500, output_tokens: 200, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
          ...reply,
        } as Anthropic.Message;
      },
    },
    models: { async retrieve() { return {}; } },
  };
  return { client, sent };
}

const extractReq = {
  instructions: "Read the receipt fields. Never return card or account numbers.",
  text: "SPOTLESS LINEN\n11/05/2026\nTOTAL 84.20",
  schema: { type: "object", properties: { totalMinor: { type: "integer" } }, required: ["totalMinor"], additionalProperties: false },
};

describe("anthropic adapter", () => {
  it("extracts with structured output on the small model and prices the call", async () => {
    const { client, sent } = fakeClaude({ content: [{ type: "text", text: '{"totalMinor":8420}', citations: null }] as Anthropic.ContentBlock[] });
    const res = await anthropicAdapter(() => client).extract!("sk-test-fake", extractReq);
    expect(res.value).toEqual({ totalMinor: 8420 });
    expect(res.usage).toEqual({ model: "claude-haiku-5-5", inputTokens: 1500, outputTokens: 200, costMicros: 250 });
    expect(sent[0]!.output_config).toEqual({ effort: "low", format: { type: "json_schema", schema: extractReq.schema } });
    expect(sent[0]!.system).toBe(extractReq.instructions);
  });

  it("uses the large model when asked, and sends an image when given", async () => {
    const { client, sent } = fakeClaude({ content: [{ type: "text", text: '{"totalMinor":1}', citations: null }] as Anthropic.ContentBlock[] });
    await anthropicAdapter(() => client).extract!("sk-test-fake", { ...extractReq, size: "large", image: { mediaType: "image/png", data: Buffer.from("fake") } });
    expect(sent[0]!.model).toBe("claude-sonnet-5-5");
    const content = sent[0]!.messages[0]!.content as Anthropic.ContentBlockParam[];
    expect(content[0]).toMatchObject({ type: "image", source: { type: "base64", media_type: "image/png" } });
  });

  it("treats refusals, cut-off answers and bad JSON as no answer", async () => {
    const refused = fakeClaude({ stop_reason: "refusal" });
    await expect(anthropicAdapter(() => refused.client).extract!("k", extractReq)).rejects.toMatchObject({ code: "refused" });
    const cut = fakeClaude({ stop_reason: "max_tokens" });
    await expect(anthropicAdapter(() => cut.client).extract!("k", extractReq)).rejects.toMatchObject({ code: "bad_output" });
    const junk = fakeClaude({ content: [{ type: "text", text: "not json", citations: null }] as Anthropic.ContentBlock[] });
    await expect(anthropicAdapter(() => junk.client).extract!("k", extractReq)).rejects.toMatchObject({ code: "bad_output" });
  });

  it("maps network failures to unavailable", async () => {
    const down = fakeClaude(new Error("socket hang up"));
    await expect(anthropicAdapter(() => down.client).extract!("k", extractReq)).rejects.toMatchObject({ code: "unavailable" });
  });
});
