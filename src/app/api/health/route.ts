import { NextResponse } from "next/server";
import { migrationsBehind, schemaState } from "@/core/schema-version";
import { pool } from "@/lib/db";

// For an uptime monitor and for whoever runs the deploy: 200 when the app can
// reach its database and the database has every migration this version
// needs, 503 otherwise. It says nothing about any business and needs no sign-in.
export const dynamic = "force-dynamic";

const answer = (body: Record<string, unknown>, status: number) =>
  NextResponse.json({ ...body, version: process.env.NEXT_PUBLIC_BUILD_ID ?? "dev" }, { status, headers: { "Cache-Control": "no-store" } });

export async function GET() {
  let have: number;
  try {
    have = Number((await pool.query("SELECT app.schema_version() AS v")).rows[0].v);
  } catch (e) {
    // No such function: a database from before the question could be asked, so it's behind by an unknown number.
    if ((e as { code?: string }).code === "42883") return answer({ ok: false, database: "behind" }, 503);
    console.error("[twopans] health check couldn't reach the database:", (e as Error).message);
    return answer({ ok: false, database: "unreachable" }, 503);
  }
  if (schemaState(have) === "behind") return answer({ ok: false, database: "behind", migrationsBehind: migrationsBehind(have) }, 503);
  return answer({ ok: true, database: "ready" }, 200);
}
