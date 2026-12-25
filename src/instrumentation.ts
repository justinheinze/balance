// Runs once when a server starts, before it handles any request. A copy set
// up with only DATABASE_URL_OWNER (the Deploy to Vercel button) gets its app
// login and secrets worked out here (scripts/derived-env.mjs), and the owner
// connection is then removed from the environment so app code never holds it.
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { applyDerivedEnv } = await import("../scripts/derived-env.mjs");
    applyDerivedEnv(process.env);
  }
}

// Called for every failure a page, route or action didn't handle. The work
// is in src/lib/error-note.ts, loaded only on the Node.js server (the check
// has to wrap the import, or the build tries to bundle the database driver
// for the other runtime too). Nothing here may throw: reporting a failure
// must never cause another.
export async function onRequestError(
  err: unknown,
  request: { path?: string; method?: string },
  context: { routeType?: string; routePath?: string },
) {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    try {
      const { noteError } = await import("./lib/error-note");
      await noteError(err, request, context);
    } catch {
      // Nothing more to do.
    }
  }
}
