// A small Model Context Protocol server over Streamable HTTP, stateless: each
// POST carries one JSON-RPC message and gets one JSON response, so it runs on
// serverless functions with no session to keep. Offers tools and prompts.
// https://modelcontextprotocol.io/specification

import { BooksLockedError } from "../books-lock";
import { z } from "zod";

export const PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26"] as const;

export interface ToolResult {
  /** Plain data; sent as structured content and as JSON text for older clients. */
  data: unknown;
}

export interface Tool<Ctx> {
  name: string;
  title: string;
  description: string;
  input: z.ZodObject;
  /** Changes the books (and can be undone). Read-only when left out. */
  write?: boolean;
  /** Leave out to offer the tool to everyone the endpoint lets in. */
  available?: (ctx: Ctx) => boolean;
  run: (ctx: Ctx, args: never) => Promise<unknown>;
}

/** Defines a tool with typed arguments. */
export function tool<Ctx, S extends z.ZodObject>(t: Omit<Tool<Ctx>, "input" | "run"> & { input: S; run: (ctx: Ctx, args: z.infer<S>) => Promise<unknown> }): Tool<Ctx> {
  return t as unknown as Tool<Ctx>;
}

/** An error a tool reports to the assistant, as a tool result rather than a protocol error. */
export class ToolError extends Error {}

type Id = string | number | null;
interface Rpc { jsonrpc: "2.0"; id?: Id; method?: string; params?: Record<string, unknown> }
export type RpcResponse =
  | { jsonrpc: "2.0"; id: Id; result: unknown }
  | { jsonrpc: "2.0"; id: Id; error: { code: number; message: string } };

const ok = (id: Id, result: unknown): RpcResponse => ({ jsonrpc: "2.0", id, result });
const fail = (id: Id, code: number, message: string): RpcResponse => ({ jsonrpc: "2.0", id, error: { code, message } });

/** A ready-made task the person can pick in their assistant, such as a month-end review. */
export interface Prompt<Ctx> {
  name: string;
  title: string;
  description: string;
  arguments?: { name: string; description: string; required?: boolean }[];
  available?: (ctx: Ctx) => boolean;
  text: (args: Record<string, string>) => string;
}

export interface ServerInfo {
  name: string;
  title: string;
  version: string;
  instructions: string;
}

/**
 * Handles one parsed JSON-RPC message. Returns null for a notification or a
 * response from the client, which get HTTP 202 and no body.
 */
export async function handleRpc<Ctx>(
  msg: unknown,
  info: ServerInfo,
  tools: Tool<Ctx>[],
  ctx: () => Promise<Ctx>,
  call: <T>(ctx: Ctx, fn: (ctx: Ctx) => Promise<T>, tool: Tool<Ctx>) => Promise<T> = (c, fn) => fn(c),
  prompts: Prompt<Ctx>[] = [],
): Promise<RpcResponse | null> {
  if (Array.isArray(msg)) return fail(null, -32600, "Send one message per request; batches aren't supported.");
  const m = msg as Rpc;
  if (!m || typeof m !== "object" || m.jsonrpc !== "2.0") return fail(null, -32600, "Not a JSON-RPC 2.0 message.");
  if (m.method === undefined) return null; // a response to us; we never ask anything
  if (m.id === undefined) return null; // a notification, such as notifications/initialized
  const id = m.id;
  const params = m.params ?? {};

  switch (m.method) {
    case "initialize": {
      const asked = String(params.protocolVersion ?? "");
      const protocolVersion = (PROTOCOL_VERSIONS as readonly string[]).includes(asked) ? asked : PROTOCOL_VERSIONS[0];
      return ok(id, {
        protocolVersion,
        capabilities: { tools: { listChanged: false }, ...(prompts.length ? { prompts: { listChanged: false } } : {}) },
        serverInfo: { name: info.name, title: info.title, version: info.version },
        instructions: info.instructions,
      });
    }
    case "ping":
      return ok(id, {});
    case "tools/list": {
      const c = await ctx();
      return ok(id, {
        tools: tools.filter((t) => !t.available || t.available(c)).map((t) => ({
          name: t.name,
          title: t.title,
          description: t.description,
          inputSchema: z.toJSONSchema(t.input),
          annotations: { title: t.title, readOnlyHint: !t.write, destructiveHint: false, idempotentHint: !t.write, openWorldHint: false },
        })),
      });
    }
    case "tools/call": {
      const c = await ctx();
      const t = tools.find((x) => x.name === params.name && (!x.available || x.available(c)));
      if (!t) return fail(id, -32602, `Unknown tool: ${String(params.name).slice(0, 60)}`);
      const args = t.input.safeParse(params.arguments ?? {});
      if (!args.success) {
        const issue = args.error.issues[0];
        return ok(id, errorResult(`Invalid arguments${issue?.path.length ? ` (${issue.path.join(".")})` : ""}: ${issue?.message ?? "check the input schema"}`));
      }
      try {
        const data = await call(c, (cc) => t.run(cc, args.data as never), t);
        return ok(id, {
          content: [{ type: "text", text: JSON.stringify(data) }],
          structuredContent: data && typeof data === "object" && !Array.isArray(data) ? data : { result: data },
        });
      } catch (e) {
        if (e instanceof ToolError || e instanceof BooksLockedError) return ok(id, errorResult(e.message));
        throw e;
      }
    }
    case "prompts/list": {
      const c = await ctx();
      return ok(id, {
        prompts: prompts.filter((p) => !p.available || p.available(c)).map(({ name, title, description, arguments: a }) => ({ name, title, description, arguments: a ?? [] })),
      });
    }
    case "prompts/get": {
      const c = await ctx();
      const p = prompts.find((x) => x.name === params.name && (!x.available || x.available(c)));
      if (!p) return fail(id, -32602, `Unknown prompt: ${String(params.name).slice(0, 60)}`);
      const raw = (params.arguments ?? {}) as Record<string, unknown>;
      const a = Object.fromEntries(Object.entries(raw).filter(([, v]) => typeof v === "string").map(([k, v]) => [k, (v as string).slice(0, 100)]));
      const missing = (p.arguments ?? []).find((x) => x.required && !a[x.name]);
      if (missing) return fail(id, -32602, `Missing argument: ${missing.name}`);
      return ok(id, { description: p.description, messages: [{ role: "user", content: { type: "text", text: p.text(a) } }] });
    }
    default:
      return fail(id, -32601, `Method not found: ${String(m.method).slice(0, 60)}`);
  }
}

const errorResult = (text: string) => ({ content: [{ type: "text", text }], isError: true });
