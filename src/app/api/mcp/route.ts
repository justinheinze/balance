import { CORS, mcpPost } from "@/lib/mcp";

// Balance's MCP server, for assistants. Streamable HTTP, stateless: POST one
// JSON-RPC message, get one JSON response. Sign-in is OAuth 2.1 (see
// /.well-known/oauth-protected-resource) or a personal access token.
export const dynamic = "force-dynamic";

export const POST = (req: Request) => mcpPost(req);

const notAllowed = () => new Response("balance's MCP server takes POST requests only.", { status: 405, headers: { Allow: "POST", ...CORS } });
export const GET = notAllowed;
export const DELETE = notAllowed;
export const OPTIONS = () => new Response(null, { status: 204, headers: CORS });
