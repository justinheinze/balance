# Database

Postgres (Neon recommended). Migrations are hand-written SQL in `db/migrations`,
applied in order by `pnpm db:setup` or `drizzle-kit migrate`, which record them
in `drizzle.__drizzle_migrations`.

## Two connection strings

| Variable | Role | Used for |
| --- | --- | --- |
| `DATABASE_URL_OWNER` | the database owner role | running migrations only (local or CI), never by the deployed app |
| `DATABASE_URL` | `ledger_app_login` | the Next.js app |

The app role must not own tables and must not be able to bypass row-level
security, or RLS stops applying to it. `pnpm db:setup` takes care of it:

```sh
pnpm db:setup
```

It applies the migrations as `DATABASE_URL_OWNER`, then creates the role named
in `DATABASE_URL` with the password in `DATABASE_URL` (or resets the password
if it exists), grants it `ledger_app`, and checks that neither it nor any role
it belongs to is a superuser or has `BYPASSRLS`, and that it owns no tables.
Don't create the role in the Neon console, which adds it to an admin group.

To do the same by hand, as the owner:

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

## Writing a policy

`app.can_read(business_id)` and its siblings (`can_write`, `is_owner`,
`can_enter`, `is_member`) are plain SQL that Postgres folds into the query
(`0041_cheap_row_checks`). They are fine for small tables. The role lookup
inside them still runs once per row of the selected business, so for a table
that will hold many rows per business, write the SELECT policy so it runs
once per query:

```sql
USING (business_id = app.current_business_id() AND (SELECT app.role_in('{owner,bookkeeper}')))
```

The payments, expenses, bank lines, raw events and audit log tables already
use this form.

## Tests

`db/tests/rls_and_integrity.sql` runs against a scratch database after all
migrations and checks isolation, roles, duplicates, balances, no-delete,
overrides and auditing. Fake data only.

```sh
psql "$SCRATCH_DATABASE_URL" -v ON_ERROR_STOP=1 -f db/tests/rls_and_integrity.sql
```
