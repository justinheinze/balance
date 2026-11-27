# Hands Off

A tax-ready bookkeeping ledger for a massage and wellness center, built on a
platform-agnostic canonical data model. Next.js + TypeScript on Vercel,
Postgres on Neon.

## Layout

| Path | What it is |
| --- | --- |
| `db/migrations` | Hand-written SQL migrations (RLS, triggers, checks). See `db/README.md`. |
| `src/core` | Canonical types, adapter interface, ledger pipeline, reports. Knows no platform. |
| `src/adapters` | One module per source (manual entry, CSV import, a card processor, a bank feed). The only code that may name a platform. |
| `src/app` | The Next.js app: sign-in, onboarding, payment and expense entry, review inbox, money sources, P&L, tax settings. |
| `docs/` | Default categories and questions for the tax preparer. |

## Money sources

Onboarding asks how the business takes payments (card processor, booking
platform, cash and checks, transfers) and whether it wants an automatic bank
feed. The answers decide which connections are offered and which screens
show; nothing is built for one center's setup. Each adapter describes itself
with `setup.kind`, so the app lists options from the registry without naming
a platform.

- Connecting goes through `/api/connect/<adapter>/callback`. Credentials are
  encrypted with `CONNECTION_SECRETS_KEY` (AES-256-GCM) in `connection_secrets`
  and never reach the browser or logs.
- Webhooks arrive at `/api/webhooks/<adapter>`. They are verified and then only
  trigger a sync; the body is never trusted as data.
- A daily Vercel cron calls `/api/cron/sync` with `CRON_SECRET` and syncs any
  connection not synced in 12 hours.
- See `.env.example` for the source keys each adapter needs. Fixtures and tests
  use fake sandbox-shaped data only.

## Running locally

1. Copy `.env.example` to `.env.local` and fill it in (Neon branch, Resend key, Blob token).
2. `pnpm install`, then `pnpm db:migrate` (uses `DATABASE_URL_OWNER`).
3. `pnpm dev`, open http://localhost:3000 and sign in with your email.

## Tests

- `db/tests/run.sh` with `SCRATCH_DATABASE_URL` set: migrations plus SQL tests for RLS and integrity.
- `pnpm test` with `TEST_DATABASE_URL` and `TEST_APP_DATABASE_URL`: unit, adapter contract and report tests.
- CI runs both against Postgres 16 on every pull request.
