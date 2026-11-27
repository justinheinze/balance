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

## Assistance

Optional AI helpers, all off until the owner turns them on in onboarding or
Settings, Assistance. Each business brings its own key for each provider; keys
are checked, encrypted with `CONNECTION_SECRETS_KEY` bound to the business and
provider, shown only by their last four characters, and decrypted in memory for
one call. Only the owner adds or removes keys; bookkeepers can use them.

- Providers are adapters in `src/adapters/ai`, picked by capability (`choose`,
  `extract`, `extract_image`). No other code names an AI provider.
- `src/core/redact.ts` replaces client names with short codes and masks account
  numbers, emails and phone numbers before anything is sent.
- Every call is logged in `ai_usage` with its cost, and calls stop when the
  month's spending reaches the business's cap (default $10).
- Nothing reaches the books until a person accepts it. Changes made through an
  assistant are marked in `audit_log.via`.

### Reading receipts

"Fill in from the receipt" on a new expense, and "Check against expense" on a
saved one (`src/core/receipt-reading.ts`):

1. Balance reads the receipt's text on its own server: OCR for JPEG, PNG and
   WebP photos, the text layer for PDFs (`src/adapters/ocr`). HEIC can be stored
   but not read yet.
2. The text is redacted, and Balance lists every amount, date and name on it
   (`src/core/receipt-candidates.ts`).
3. A `choose` model picks the total, date and vendor among those options, with a
   confidence for each. Picks under 0.7 go to an `extract` model with the same
   redacted text, plus the photo only when the owner turned on sending photos.
4. The result is an `ai_suggestions` row. Saving the expense marks it accepted
   (or rejected if the person changed the total or date); on a saved expense, a
   person says whether the reading was right. It never edits an expense.

### Category suggestions and column guesses

- **Spending to sort** (`src/core/category-suggestions.ts`): "Suggest categories"
  in the review inbox asks a `choose` model to pick one of the business's own
  expense categories for each open money-out line that no rule catches. It sees
  the redacted description, amount and date, and how similar lines were sorted
  before. Confident picks (0.35 and up) preselect the category; the person
  still adds the expense. Each line is asked about once. Adding the expense with
  the suggested category accepts it; another category or setting the line
  aside rejects it (`src/core/suggestions.ts`).
- **New CSV formats** (`src/core/import-mapping-guess.ts`): "Ask the column
  helper" on the import screen picks a column for each field. The model sees
  column names and the shape of each column's values, with examples only for
  dates, times, amounts and payment method words, never names or descriptions.
  Picks under 0.5 are left for the person. Importing with every picked column
  kept accepts the guess.

### Ask your books

"Ask about your books" on the Reports page (`src/core/ask.ts`) answers a
question from the business's own reports, for owners and bookkeepers when the
helper is on:

1. The question is redacted, so a client's name becomes their code.
2. A small `extract` model picks up to three of the read-only report tools the
   assistants use (profit and loss, entries, payments, missing receipts, sales
   tax, tax lines, categories) and their period. It doesn't see any data.
3. Balance runs them as the person asking, under row-level security.
4. A large `extract` model answers from those rows only, quoting amounts as
   they appear and never adding them up itself.
5. Every amount in the answer must appear in the rows. If one doesn't, the
   answer is held back and only the rows are shown. Questions that depend on a
   tax rule are pointed to the tax preparer. Client codes are turned back into
   names on Balance's side for the person asking.

## Connected assistants (MCP)

Assistants can read a business's books over the Model Context Protocol at
`/api/mcp` (Streamable HTTP, stateless JSON). An assistant always acts as one
member in one business, so row-level security still applies, and front desk
staff can't connect one. Client names come back only as codes such as
"Client 4F2A" (`find_client` looks one up).

- A connection reads, or reads and records (owners and bookkeepers only, chosen
  on the consent screen or when making a token). Recording tools add expenses
  and payments, turn bank lines into expenses and change categories. Each change
  is listed in `assistant_changes` and in Settings, Connected assistants, where
  a person can undo it (payments and expenses are voided, categories put back).
  There are no tools for tax settings, mappings, members or connections.
- Ready-made prompts (month-end review, sorting bank lines, chasing receipts, a
  summary for the preparer) are offered through MCP prompts.
- Limits: 120 calls a minute per connection (30 that record), 20 client
  registrations an hour and 60 token requests a minute per address.

- Assistant apps sign in with OAuth 2.1: Balance is its own authorization
  server (`/.well-known/oauth-authorization-server`, dynamic client
  registration at `/api/oauth/register`, PKCE S256 required, consent screen at
  `/oauth/authorize` where the member picks the business). Access tokens last
  an hour; refresh tokens rotate.
- Scripts and headless agents use a personal access token from Settings,
  Connected assistants, sent as `Authorization: Bearer`.
- Only SHA-256 hashes of tokens and codes are stored. Removing a connection,
  or the member losing access, stops it at once. Each call is marked
  `assistant:<grant id>` in `app.via` for the audit log.

### Skills pack

Settings, Connected assistants has a "Download the skills pack" zip
(`src/core/skills.ts`): one folder per skill with a SKILL.md, for assistant
apps that load skills. They cover closing a month, sorting bank lines,
chasing receipts, the preparer summary, a sales tax check and recording from
notes. Each uses only the connector's tools, quotes Balance's totals, and
lists tax-rule questions for the preparer. The two that record ask the person
to confirm first and use `request_id`, and a test checks every tool a skill
names exists.

## Demo mode

For showing Balance before anyone uses it for real. Set `DEMO_MODE=on` and
the last onboarding step offers "Fill this business with sample data"
(checked by default). The new business then gets about a year of made-up
books: clients, payments, deposits, fees, gift cards, packages, expenses,
receipts and bank lines, shaped by the onboarding answers (no retail answer,
no product sales; cash only, no deposits; and so on). If the owner collects
sales tax but left the rate blank, a "Sales tax (sample rate)" of 8.25% is
added. Every name is clearly fictional.

A sample business shows a banner on every page. Its owner can choose
"Start over" there to delete the business and everything in it and go
through onboarding again.

Real businesses are never touched. Only a brand-new, empty business can be
marked as a sample, in the same transaction onboarding creates it
(`app.mark_demo_business` in `db/migrations/0019_demo.sql`). Only a marked
business can be filled or deleted, and the no-delete guards on financial
records still refuse every other delete. Turn `DEMO_MODE` off before real
people use the app; existing samples keep working and can still be deleted.

## Running locally

1. Copy `.env.example` to `.env.local` and fill it in (Neon branch, Resend key, Blob token).
2. `pnpm install`, then `pnpm db:migrate` (uses `DATABASE_URL_OWNER`).
3. `pnpm dev`, open http://localhost:3000 and sign in with your email.

## Tests

- `db/tests/run.sh` with `SCRATCH_DATABASE_URL` set: migrations plus SQL tests for RLS and integrity.
- `pnpm test` with `TEST_DATABASE_URL` and `TEST_APP_DATABASE_URL`: unit, adapter contract and report tests.
- CI runs both against Postgres 16 on every pull request.
