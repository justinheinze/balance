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
