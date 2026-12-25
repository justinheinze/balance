import "server-only";
import { manualAdapter } from "@/adapters/manual";
import { grantForToken } from "@/core/grants";
import { manualConnection } from "@/core/ledger";
import { PROMPTS, SERVER_INFO, TOOLS, type McpCtx } from "@/core/mcp";
import { handleRpc, ToolError } from "@/core/mcp/server";
import { ledger, pool } from "./db";
import { overLimit, tooMany } from "./rate-limit";
import { appOrigin } from "./feeds";
import { planFor, PROFILE_SOURCE_COLUMNS } from "./sources";
import { files } from "./files";

// Glue between the MCP endpoint and the ledger: who the bearer token is, and
// running each tool call as that member with the grant noted for the audit log.
// Limits: 120 calls a minute per connection, of which 30 may record.

export const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type, Mcp-Protocol-Version, Mcp-Session-Id",
  "Access-Control-Expose-Headers": "WWW-Authenticate",
};

export async function oauthMetadata() {
  const origin = await appOrigin();
  return {
    resource: {
      resource: `${origin}/api/mcp`,
      authorization_servers: [origin],
      scopes_supported: ["read", "write"],
      bearer_methods_supported: ["header"],
      resource_name: "two pans",
    },
    server: {
      issuer: origin,
      authorization_endpoint: `${origin}/oauth/authorize`,
      token_endpoint: `${origin}/api/oauth/token`,
      registration_endpoint: `${origin}/api/oauth/register`,
      scopes_supported: ["read", "write"],
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none"],
    },
  };
}

const json = (body: unknown, status = 200, extra: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...CORS, ...extra } });

export async function mcpPost(req: Request): Promise<Response> {
  const origin = await appOrigin();
  const unauthorized = (description: string) =>
    json({ error: "invalid_token", error_description: description }, 401, {
      "WWW-Authenticate": `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource/api/mcp", error="invalid_token"`,
    });
  const header = req.headers.get("authorization") ?? "";
  const token = header.match(/^Bearer\s+(\S+)$/i)?.[1];
  if (!token) return unauthorized("Connect this assistant to two pans first.");
  const grant = await grantForToken(pool, token);
  if (!grant) return unauthorized("This connection has expired or was removed.");
  if (await overLimit(`mcp:${grant.grantId}`, 60, 120)) return tooMany(30, CORS);

  let msg: unknown;
  try {
    msg = await req.json();
  } catch {
    return json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "The body isn't valid JSON." } }, 400);
  }
  const base: McpCtx = {
    businessId: grant.actor.businessId,
    userId: grant.actor.userId,
    grantId: grant.grantId,
    role: grant.role,
    scope: grant.scope,
    ledger,
    entry: { adapter: manualAdapter, connection: manualConnection(grant.actor.businessId) },
    db: null,
    ...(files ? { receiptUploadUrl: (ticket: string) => `${origin}/api/mcp/receipts/${ticket}` } : {}),
    inboxOptions: async (db, businessId) => {
      const p = (await db.query(`SELECT ${PROFILE_SOURCE_COLUMNS} FROM business_profiles WHERE business_id = $1`, [businessId])).rows[0];
      const { features } = planFor(p);
      return { bank: features.bank, deposits: features.deposits };
    },
  };
  try {
    const res = await handleRpc(msg, SERVER_INFO, TOOLS, async () => base, async (c, fn, tool) => {
      if (tool.write && (await overLimit(`mcpw:${grant.grantId}`, 60, 30))) throw new ToolError("That's a lot of changes in a minute. Wait a moment, then carry on.");
      return ledger.tx(grant.actor, async (db) => {
        await db.query("SELECT set_config('app.via', $1, true)", [`assistant:${grant.grantId}`]);
        return fn({ ...c, db });
      });
    }, PROMPTS);
    return res ? json(res) : new Response(null, { status: 202, headers: CORS });
  } catch (e) {
    console.error("mcp call failed", e instanceof Error ? e.message : e);
    const id = (msg as { id?: unknown })?.id ?? null;
    return json({ jsonrpc: "2.0", id, error: { code: -32603, message: "two pans couldn't finish that. Try again." } });
  }
}
