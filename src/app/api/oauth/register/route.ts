import { OAuthError, registerClient } from "@/core/grants";
import { pool } from "@/lib/db";
import { CORS } from "@/lib/mcp";
import { addressKey, overLimit, tooMany } from "@/lib/rate-limit";

// RFC 7591 dynamic client registration. Public clients only; PKCE does the rest.
export async function POST(req: Request) {
  if (await overLimit(addressKey(req, "register"), 3600, 20)) return tooMany(600, CORS);
  let meta: Record<string, unknown>;
  try {
    meta = await req.json();
  } catch {
    return err("invalid_client_metadata", "Send the client metadata as JSON.");
  }
  if (meta.token_endpoint_auth_method && meta.token_endpoint_auth_method !== "none")
    return err("invalid_client_metadata", "two pans registers public clients only (token_endpoint_auth_method none, with PKCE).");
  try {
    const c = await registerClient(pool, meta);
    return Response.json({
      client_id: c.id, client_id_issued_at: Math.floor(Date.now() / 1000), client_name: c.name, redirect_uris: c.redirectUris,
      grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none",
    }, { status: 201, headers: { "Cache-Control": "no-store", ...CORS } });
  } catch (e) {
    if (e instanceof OAuthError) return err(e.code, e.message);
    throw e;
  }
}
export const OPTIONS = () => new Response(null, { status: 204, headers: CORS });

const err = (error: string, error_description: string) =>
  Response.json({ error, error_description }, { status: 400, headers: { "Cache-Control": "no-store", ...CORS } });
