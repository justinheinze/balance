import "server-only";
import { fileStoreFromEnv } from "@/adapters/storage";

/** Private file storage (Vercel Blob or a local folder), or null when none is set up. See src/adapters/storage. */
export const files = fileStoreFromEnv();

/** Streams a stored file as a private response, or a 404 when it's gone. */
export async function fileResponse(pathname: string, headers: Record<string, string>): Promise<Response> {
  const stream = files && (await files.get(pathname));
  if (!stream) return new Response("Not found", { status: 404 });
  return new Response(stream, { headers: { "X-Content-Type-Options": "nosniff", "Cache-Control": "private, no-store", ...headers } });
}
