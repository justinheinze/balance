import { CORS, oauthMetadata } from "@/lib/mcp";

// RFC 8414: Balance's own OAuth 2.1 authorization server, for assistants.
export const dynamic = "force-dynamic";
export async function GET() {
  return Response.json((await oauthMetadata()).server, { headers: CORS });
}
export const OPTIONS = () => new Response(null, { status: 204, headers: CORS });
