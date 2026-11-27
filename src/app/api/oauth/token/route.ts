import { OAuthError, tokenRequest } from "@/core/grants";
import { pool } from "@/lib/db";
import { CORS } from "@/lib/mcp";
import { addressKey, overLimit, tooMany } from "@/lib/rate-limit";

// OAuth 2.1 token endpoint: trades a code (with its PKCE verifier) or a refresh token for tokens.
export async function POST(req: Request) {
  if (await overLimit(addressKey(req, "token"), 60, 60)) return tooMany(60, CORS);
  let fields: Record<string, string>;
  try {
    fields = Object.fromEntries(new URLSearchParams(await req.text()));
  } catch {
    return err("invalid_request", "Send the request form-encoded.");
  }
  try {
    return Response.json(await tokenRequest(pool, fields), { headers: { "Cache-Control": "no-store", Pragma: "no-cache", ...CORS } });
  } catch (e) {
    if (e instanceof OAuthError) return err(e.code, e.message, e.code === "invalid_client" ? 401 : 400);
    throw e;
  }
}
export const OPTIONS = () => new Response(null, { status: 204, headers: CORS });

const err = (error: string, error_description: string, status = 400) =>
  Response.json({ error, error_description }, { status, headers: { "Cache-Control": "no-store", ...CORS } });
