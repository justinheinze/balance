import { CORS, oauthMetadata } from "@/lib/mcp";

// RFC 9728: where an assistant learns how to sign in to /api/mcp.
export const dynamic = "force-dynamic";
export async function GET() {
  return Response.json((await oauthMetadata()).resource, { headers: CORS });
}
export const OPTIONS = () => new Response(null, { status: 204, headers: CORS });
