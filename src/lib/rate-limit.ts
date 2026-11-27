import "server-only";
import { createHash } from "node:crypto";
import { pool } from "./db";

/** Counts a hit on `key`; true when it is over `max` in the current window. */
export async function overLimit(key: string, windowSeconds: number, max: number): Promise<boolean> {
  const { rows } = await pool.query("SELECT app.rate_limit_hit($1, $2, $3) AS ok", [key.slice(0, 120), windowSeconds, max]);
  return rows[0].ok === false;
}

/** A key for the caller's network address. Only a hash is stored, never the address. */
export function addressKey(req: Request, prefix: string): string {
  const ip = (req.headers.get("x-real-ip") ?? req.headers.get("x-forwarded-for")?.split(",")[0] ?? "unknown").trim();
  return `${prefix}:${createHash("sha256").update(ip).digest("base64url").slice(0, 32)}`;
}

export function tooMany(seconds: number, headers: Record<string, string> = {}): Response {
  return Response.json(
    { error: "rate_limited", error_description: "Too many requests. Wait a moment and try again." },
    { status: 429, headers: { "Retry-After": String(seconds), "Cache-Control": "no-store", ...headers } },
  );
}
