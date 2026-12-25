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
//
// With no owner connection the build can't migrate, so on a production deploy
// it checks instead: it asks the database how up to date it is and waits a
// few minutes for the migrations to arrive from wherever they're run (the
// "Migrate database" workflow, or `pnpm db:setup` by hand). If the database
// is still behind, the build fails and the previous deployment stays live.
// SCHEMA_CHECK=off skips the check; SCHEMA_WAIT_SECONDS changes the wait.
import { spawnSync } from "node:child_process";
import { applyDerivedEnv, derivedEnv, ownerUrl } from "./derived-env.mjs";
import { waitForSchema } from "./schema-check.mjs";

const run = (cmd, args, env = process.env) => {
  const r = spawnSync(cmd, args, { stdio: "inherit", env });
  if (r.status !== 0) process.exit(r.status ?? 1);
};

const where = process.env.VERCEL_ENV ?? "local";
const hasOwner = Boolean(ownerUrl(process.env));
const previewAllowed = ["on", "true", "1", "yes"].includes((process.env.DB_SETUP_ON_PREVIEW ?? "").trim().toLowerCase());

const off = (v) => ["off", "false", "0", "no"].includes((v ?? "").trim().toLowerCase());

if (!hasOwner) {
  console.log("[twopans] No database owner connection (DATABASE_URL_OWNER, or Neon added through Vercel), so the database isn't set up during this build. Run `pnpm db:setup` yourself before deploying new versions.");
  const appUrl = derivedEnv(process.env).DATABASE_URL ?? process.env.DATABASE_URL?.trim();
  if (where === "production" && appUrl && !off(process.env.SCHEMA_CHECK)) {
    const waitSeconds = Math.max(0, Number(process.env.SCHEMA_WAIT_SECONDS ?? 420) || 0);
    const state = await waitForSchema({ url: appUrl, waitSeconds });
    if (state === "behind") {
      console.error(`[twopans] The database is missing migrations this version needs, and none arrived in ${waitSeconds} seconds. Nothing was deployed: the previous version is still live. Apply them (the "Migrate database" workflow, or \`pnpm db:setup\` with the owner connection) and deploy again. To deploy anyway, set SCHEMA_CHECK=off.`);
      process.exit(1);
    }
    console.log(state === "ready" ? "[twopans] The database has every migration this version needs." : "[twopans] Carrying on with the build without that check.");
  }
} else if (where === "production" || (where === "preview" && previewAllowed)) {
  console.log(`[twopans] Setting up the database for this ${where} deploy…`);
  run(process.execPath, ["scripts/db-setup.mjs"]);
} else {
  console.log(`[twopans] ${where} deploy: database setup skipped (set DB_SETUP_ON_PREVIEW=on for a Preview-only database to run it here).`);
}

// The build itself needs the derived settings too (AUTH_SECRET at least); the
// owner connection isn't passed on to it.
const buildEnv = { ...process.env };
applyDerivedEnv(buildEnv);
run(process.execPath, ["node_modules/next/dist/bin/next", "build"], buildEnv);
