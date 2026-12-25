// The server half of error reporting: note a failure in the database for the
// operator's page and, when the host set a Sentry-style address, send it
// there too (src/core/error-report.ts). Kept apart from src/instrumentation.ts
// so the database driver is only ever loaded by the Node.js server.
import { describeError, forward, parseDsn, worthReporting } from "@/core/error-report";
import { pool } from "./db";

export async function noteError(
  err: unknown,
  request: { path?: string; method?: string },
  context: { routeType?: string; routePath?: string },
): Promise<void> {
  if (!worthReporting(err)) return;
  const e = describeError(err, request, context);
  const dsn = parseDsn(process.env.ERROR_REPORT_DSN || process.env.SENTRY_DSN);
  await Promise.allSettled([
    pool.query("SELECT app.report_error($1, $2, $3, $4, $5)", [e.digest ?? null, `${e.name}: ${e.message}`.slice(0, 500), e.path, e.method, e.kind]),
    dsn ? forward(dsn, e, { release: process.env.NEXT_PUBLIC_BUILD_ID, environment: process.env.VERCEL_ENV || process.env.NODE_ENV }) : Promise.resolve(false),
  ]);
}
