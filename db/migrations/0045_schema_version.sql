-- 0045_schema_version
-- Lets the running app ask how far the database's migrations have got, so a
-- health check (and the build) can tell when the code is ahead of the
-- database. The app's own role can't read the migrations table; this answers
-- with one number and nothing else: the newest applied migration's timestamp
-- from db/migrations/meta/_journal.json.

CREATE FUNCTION app.schema_version() RETURNS bigint
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT coalesce(max(created_at), 0)::bigint FROM drizzle.__drizzle_migrations
$$;
REVOKE ALL ON FUNCTION app.schema_version() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.schema_version() TO ledger_app;
