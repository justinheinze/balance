// Is the database as far along as this version of the code needs?
//
// Every migration has a timestamp in db/migrations/meta/_journal.json; the
// database answers app.schema_version() with the newest one applied
// (db/migrations/0045_schema_version.sql). The health check compares the two,
// so a deploy whose database was never migrated says so instead of failing
// one screen at a time. scripts/schema-check.mjs does the same for the build.

import journal from "../../db/migrations/meta/_journal.json";

/** The newest migration this copy of the code ships with. */
export const EXPECTED_SCHEMA_VERSION: number = journal.entries.reduce((max, e) => Math.max(max, e.when), 0);

export type SchemaState = "ready" | "behind";

export function schemaState(have: number, expected = EXPECTED_SCHEMA_VERSION): SchemaState {
  return have >= expected ? "ready" : "behind";
}

/** How many of this code's migrations the database is missing. */
export function migrationsBehind(have: number): number {
  return journal.entries.filter((e) => e.when > have).length;
}
