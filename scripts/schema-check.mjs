// Is the database as far along as this version of the code needs?
//
// Every migration has a timestamp in db/migrations/meta/_journal.json, and
// the database answers app.schema_version() with the newest one it has
// applied. The code is ahead when its newest timestamp is later than that.
// Used by the build (scripts/vercel-build.mjs) and written to match
// src/core/schema-version.ts, which the running app's health check uses.
import { readFileSync } from "node:fs";
import pg from "pg";

/** The newest migration this copy of the code ships with. */
export function expectedSchemaVersion(journalPath = "db/migrations/meta/_journal.json") {
  const { entries } = JSON.parse(readFileSync(journalPath, "utf8"));
  return entries.reduce((max, e) => Math.max(max, Number(e.when)), 0);
}

/** The newest migration the database has applied; 0 when it's from before the question could be asked. */
export async function databaseSchemaVersion(connectionString) {
  const client = new pg.Client({ connectionString, connectionTimeoutMillis: 15_000 });
  await client.connect();
  try {
    const { rows } = await client.query("SELECT app.schema_version() AS v");
    return Number(rows[0].v);
  } catch (e) {
    // 42883: no such function. 3F000: no such schema (an empty database).
    if (e.code === "42883" || e.code === "3F000") return 0;
    throw e;
  } finally {
    await client.end().catch(() => {});
  }
}

/**
 * Waits for the database to catch up with the code, asking every few seconds.
 * Resolves to "ready", "behind" (still behind when the wait ran out) or
 * "unknown" (the database couldn't be asked, so nothing is known either way).
 */
export async function waitForSchema({ url, expected = expectedSchemaVersion(), waitSeconds = 420, everySeconds = 10, log = console.log, read = databaseSchemaVersion, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  const until = Date.now() + waitSeconds * 1000;
  let told = false;
  for (;;) {
    let have;
    try {
      have = await read(url);
    } catch (e) {
      log(`[twopans] Couldn't ask the database how up to date it is (${e.message}).`);
      return "unknown";
    }
    if (have >= expected) return "ready";
    if (Date.now() >= until) return "behind";
    if (!told) {
      log("[twopans] The database is behind this version of the code. Waiting for its migrations to be applied…");
      told = true;
    }
    await sleep(everySeconds * 1000);
  }
}
