# Database

Postgres on Neon. Migrations are hand-written SQL in `db/migrations`, applied in
order by `drizzle-kit migrate` (which records them in `drizzle.__drizzle_migrations`).

## Two connection strings, set by hand in Vercel

| Variable | Role | Used for |
| --- | --- | --- |
| `DATABASE_URL_OWNER` | the Neon project owner role | running migrations only (local or CI), never by the deployed app |
| `DATABASE_URL` | `ledger_app_login` | the Next.js app |

The app role must not own tables and must not have `BYPASSRLS`, or row-level
security stops applying to it. Create it with SQL as the owner, not in the
Neon console, so it gets exactly these attributes:

```sql
CREATE ROLE ledger_app_login LOGIN PASSWORD '<generate one>' NOBYPASSRLS IN ROLE ledger_app;
-- Check: should return false
SELECT rolbypassrls FROM pg_roles WHERE rolname = 'ledger_app_login';
```

## Background work

Syncs and webhooks have no signed-in user. They run as the member who made the
connection (`connections.connected_by`), so row-level security still applies.
To find that connection they use three narrow `SECURITY DEFINER` functions
granted only to `ledger_app`: `app.connections_due_for_sync`,
`app.connection_for_webhook` and `app.record_sync_failure`.

## Request context

Every app query runs in a transaction that first sets:

```sql
SELECT set_config('app.user_id', $1, true), set_config('app.business_id', $2, true);
```

Policies read these through `app.current_user_id()` / `app.current_business_id()`.
With nothing set, every tenant table reads as empty.

## Tests

`db/tests/rls_and_integrity.sql` runs against a scratch database after all
migrations and checks isolation, roles, duplicates, balances, no-delete,
overrides and auditing. Fake data only.

```sh
psql "$SCRATCH_DATABASE_URL" -v ON_ERROR_STOP=1 -f db/tests/rls_and_integrity.sql
```
