// One-command database setup: `pnpm db:setup`.
//
// 1. Applies every migration in db/migrations as the owner role
//    (DATABASE_URL_OWNER), recording them in drizzle.__drizzle_migrations
//    exactly as `drizzle-kit migrate` does. Safe to run again: applied
//    migrations are skipped.
// 2. Creates (or updates) the login role named in DATABASE_URL, with the
//    password in DATABASE_URL, as a member of `ledger_app`, and checks it
//    can't bypass row-level security and owns no tables.
//
// Reads .env.local (then .env) when the variables aren't already set.
import { existsSync } from "node:fs";
import pg from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";

for (const f of [".env.local", ".env"]) if (existsSync(f)) process.loadEnvFile(f);

const ownerUrl = process.env.DATABASE_URL_OWNER;
const appUrl = process.env.DATABASE_URL;
if (!ownerUrl || !appUrl) {
  console.error("Set DATABASE_URL_OWNER (owner role) and DATABASE_URL (app role) in .env.local first. See README.md.");
  process.exit(1);
}

const app = new URL(appUrl);
const appRole = decodeURIComponent(app.username);
const appPassword = decodeURIComponent(app.password);
const owner = new URL(ownerUrl);
if (!appRole || !appPassword) {
  console.error("DATABASE_URL needs a user name and password, e.g. postgres://ledger_app_login:<password>@host/db");
  process.exit(1);
}
if (appRole === decodeURIComponent(owner.username)) {
  console.error("DATABASE_URL must use its own role (e.g. ledger_app_login), not the owner role, or row-level security won't apply.");
  process.exit(1);
}

const client = new pg.Client({ connectionString: ownerUrl });
await client.connect();
try {
  console.log("Applying migrations…");
  await migrate(drizzle(client), { migrationsFolder: "./db/migrations" });
  const { rows: applied } = await client.query("SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations");
  console.log(`  ${applied[0].n} migrations applied.`);

  const { rowCount: exists } = await client.query("SELECT 1 FROM pg_roles WHERE rolname = $1", [appRole]);
  const { rows: stmt } = await client.query(
    exists
      ? "SELECT format('ALTER ROLE %I LOGIN PASSWORD %L', $1::text, $2::text) AS sql"
      : "SELECT format('CREATE ROLE %I LOGIN PASSWORD %L NOBYPASSRLS', $1::text, $2::text) AS sql",
    [appRole, appPassword],
  );
  await client.query(stmt[0].sql);
  const { rows: grant } = await client.query("SELECT format('GRANT ledger_app TO %I', $1::text) AS sql", [appRole]);
  await client.query(grant[0].sql);
  console.log(`${exists ? "Updated" : "Created"} app role ${appRole} (member of ledger_app).`);

  // The role itself, and every role it belongs to, must be unable to skip
  // row-level security (e.g. a role made in a hosting console that joined an
  // admin group), and it must own nothing.
  const { rows: check } = await client.query(
    `WITH RECURSIVE member_of(oid) AS (
         SELECT oid FROM pg_roles WHERE rolname = $1
         UNION SELECT m.roleid FROM pg_auth_members m JOIN member_of ON m.member = member_of.oid)
     SELECT r.rolname AS name, r.rolbypassrls AS bypass, r.rolsuper AS super,
            (SELECT count(*)::int FROM pg_class c WHERE c.relowner = r.oid) AS owned
       FROM member_of JOIN pg_roles r ON r.oid = member_of.oid`,
    [appRole],
  );
  const bad = check.find((c) => c.bypass || c.super || (c.name === appRole && c.owned > 0));
  if (bad) {
    const why = bad.super ? "is a superuser" : bad.bypass ? "can bypass row-level security" : `owns ${bad.owned} tables`;
    console.error(`Problem: ${bad.name === appRole ? appRole : `${appRole} belongs to ${bad.name}, which`} ${why}. Use a fresh role name in DATABASE_URL so this script creates it.`);
    process.exit(1);
  }
  console.log("Checked: the app role can't bypass row-level security and owns no tables.");
} catch (e) {
  console.error(`Database setup stopped: ${e.message}${e.detail ? ` (${e.detail})` : ""}`);
  process.exit(1);
} finally {
  await client.end();
}

// Confirm the app can actually sign in with DATABASE_URL.
const appClient = new pg.Client({ connectionString: appUrl });
try {
  await appClient.connect();
  await appClient.query("SELECT 1 FROM businesses LIMIT 1");
  console.log("Checked: DATABASE_URL connects and can read the app's tables.");
} catch (e) {
  console.error(`DATABASE_URL couldn't connect as ${appRole}: ${e.message}`);
  process.exitCode = 1;
} finally {
  await appClient.end().catch(() => {});
}
console.log(process.exitCode ? "" : "Database ready.");
