import { defineConfig } from "drizzle-kit";

// Migrations are hand-written SQL (RLS, triggers and checks stay explicit).
// DATABASE_URL_OWNER is the Neon owner role, used only to run migrations.
export default defineConfig({
  dialect: "postgresql",
  schema: "./db/schema.ts",
  out: "./db/migrations",
  dbCredentials: { url: process.env.DATABASE_URL_OWNER! },
});
