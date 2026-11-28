// Vercel's build command (vercel.json). Sets up the database, then builds.
//
// Production deploys run `pnpm db:setup` first when there's an owner
// connection (DATABASE_URL_OWNER, or Neon added through Vercel): new migrations are applied (all of them in one transaction, so a
// failure leaves the database as it was) and the app's login is created or
// updated. If that fails the build fails, and Vercel keeps the previous
// deployment live, so a half-ready database never meets new code.
//
// Preview deploys skip it unless DB_SETUP_ON_PREVIEW=on, which belongs only on
// a Preview DATABASE_URL_OWNER pointing at a separate database (a Neon
// branch). Otherwise a preview of unfinished work would change the real books.
import { spawnSync } from "node:child_process";
import { applyDerivedEnv, ownerUrl } from "./derived-env.mjs";

const run = (cmd, args, env = process.env) => {
  const r = spawnSync(cmd, args, { stdio: "inherit", env });
  if (r.status !== 0) process.exit(r.status ?? 1);
};

const where = process.env.VERCEL_ENV ?? "local";
const hasOwner = Boolean(ownerUrl(process.env));
const previewAllowed = ["on", "true", "1", "yes"].includes((process.env.DB_SETUP_ON_PREVIEW ?? "").trim().toLowerCase());

if (!hasOwner) {
  console.log("[balance] No database owner connection (DATABASE_URL_OWNER, or Neon added through Vercel), so the database isn't set up during this build. Run `pnpm db:setup` yourself before deploying new versions.");
} else if (where === "production" || (where === "preview" && previewAllowed)) {
  console.log(`[balance] Setting up the database for this ${where} deploy…`);
  run(process.execPath, ["scripts/db-setup.mjs"]);
} else {
  console.log(`[balance] ${where} deploy: database setup skipped (set DB_SETUP_ON_PREVIEW=on for a Preview-only database to run it here).`);
}

// The build itself needs the derived settings too (AUTH_SECRET at least); the
// owner connection isn't passed on to it.
const buildEnv = { ...process.env };
applyDerivedEnv(buildEnv);
run(process.execPath, ["node_modules/next/dist/bin/next", "build"], buildEnv);
