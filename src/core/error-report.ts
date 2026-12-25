// Reporting failures to whoever runs the copy. Every unhandled failure is
// noted in the database (migration 0048) for the operator's page. If the host
// also sets ERROR_REPORT_DSN (or SENTRY_DSN) to a Sentry-style address, each
// is sent there too, by a plain web request: Sentry, GlitchTip and Bugsink
// all take the same form, and no package is needed.
//
// What is sent: the error's name, message and stack, and the page it
// happened on. Never cookies, headers, form contents, who was signed in, or
// the query string.

import { randomUUID } from "node:crypto";
import { BOOKS_LOCKED_DIGEST, READ_ONLY_DIGEST } from "./books-lock";

export interface Dsn { url: string; key: string }

/** Reads "https://<key>@<host>/<project>" into where to send and the key to send with. Null when it isn't one. */
export function parseDsn(dsn: string | undefined): Dsn | null {
  if (!dsn?.trim()) return null;
  let u: URL;
  try {
    u = new URL(dsn.trim());
  } catch {
    return null;
  }
  const project = u.pathname.replace(/^\/+|\/+$/g, "");
  if (!/^https?:$/.test(u.protocol) || !u.username || !project) return null;
  const at = project.lastIndexOf("/");
  const prefix = at >= 0 ? `/${project.slice(0, at)}` : "";
  return { url: `${u.protocol}//${u.host}${prefix}/api/${project.slice(at + 1)}/envelope/`, key: u.username };
}

/** A path with nothing after "?" and no more than 300 characters. */
export function cleanPath(path: string | undefined): string {
  return (path ?? "").split(/[?#]/)[0]!.slice(0, 300);
}

/**
 * Whether a failure is worth telling the host about. Not the two a person is
 * simply told about (an entry in a locked period, a read-only business), and
 * not the signals the framework throws to redirect or show "not found".
 */
export function worthReporting(err: unknown): boolean {
  const digest = (err as { digest?: unknown } | null)?.digest;
  if (digest === BOOKS_LOCKED_DIGEST || digest === READ_ONLY_DIGEST) return false;
  if (typeof digest === "string" && /^(NEXT_|DYNAMIC_SERVER_USAGE|BAILOUT_)/.test(digest)) return false;
  return true;
}

export interface ReportedError { name: string; message: string; stack?: string; digest?: string; path: string; method: string; kind: string }

export function describeError(err: unknown, request: { path?: string; method?: string }, context: { routeType?: string; routePath?: string }): ReportedError {
  const e = err instanceof Error ? err : new Error(typeof err === "string" ? err : "Unknown error");
  const digest = (err as { digest?: unknown } | null)?.digest;
  return {
    name: e.name || "Error",
    message: (e.message || "Unknown error").slice(0, 500),
    stack: e.stack?.slice(0, 8000),
    digest: typeof digest === "string" ? digest.slice(0, 80) : undefined,
    // The route's pattern when known ("/b/[businessId]/payments"), so one failure on many businesses reads as one.
    path: cleanPath(context.routePath || request.path),
    method: (request.method ?? "").slice(0, 10),
    kind: (context.routeType ?? "").slice(0, 40),
  };
}

/** The body of one report, in the three-line form Sentry-style services take. */
export function envelope(e: ReportedError, opts: { release?: string; environment?: string; now?: Date; id?: string } = {}): string {
  const id = (opts.id ?? randomUUID()).replace(/-/g, "");
  const now = opts.now ?? new Date();
  const event = {
    event_id: id,
    timestamp: now.getTime() / 1000,
    platform: "node",
    level: "error",
    ...(opts.release ? { release: opts.release } : {}),
    ...(opts.environment ? { environment: opts.environment } : {}),
    transaction: e.path,
    exception: { values: [{ type: e.name, value: e.message }] },
    tags: { kind: e.kind, method: e.method, ...(e.digest ? { digest: e.digest } : {}) },
    extra: { stack: e.stack ?? "" },
  };
  return `${JSON.stringify({ event_id: id, sent_at: now.toISOString() })}\n${JSON.stringify({ type: "event" })}\n${JSON.stringify(event)}\n`;
}

/** Sends one report to a Sentry-style service. Never throws: reporting a failure must not cause another. */
export async function forward(dsn: Dsn, e: ReportedError, opts: { release?: string; environment?: string } = {}): Promise<boolean> {
  try {
    const res = await fetch(dsn.url, {
      method: "POST",
      headers: { "Content-Type": "application/x-sentry-envelope", "X-Sentry-Auth": `Sentry sentry_version=7, sentry_key=${dsn.key}, sentry_client=balance/1` },
      body: envelope(e, opts),
      signal: AbortSignal.timeout(5000),
    });
    return res.ok;
  } catch {
    return false;
  }
}
