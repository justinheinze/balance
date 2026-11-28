# balance

Tax-ready bookkeeping for small service businesses: wellness centers, massage
studios, salons and home-based practices. The front desk records payments, the
owner reviews expenses, deposits and bank lines, and the tax preparer gets
clean reports. Onboarding asks how the business works and turns features on or
off to match.

Built with Next.js and TypeScript on Postgres, with row-level security keeping
each business's books separate.

**AI is optional.** Every feature works without it, and there's nothing to set
up on the server. The AI helpers stay off until an owner turns one on and adds
their own provider key, and nobody can reach the books through an assistant
until someone connects one. All of it lives in one place: **Settings, AI**.

> **Not tax advice.** balance records and organizes numbers. Anything that
> depends on a tax rule is left as a question for your tax preparer. Use it at
> your own risk; see [LICENSE](LICENSE).

- [Run it with Docker](#run-it-with-docker) (one command, no web hosting or accounts needed)
- [Try it on your own machine](#try-it-on-your-own-machine) (for working on the code)
- [Host your own copy](#host-your-own-copy) (Vercel, Neon, Vercel Blob, Resend)
- [Settings reference](.env.example)
- [How it works](#how-it-works)

## Run it with Docker

balance can run entirely on one computer, with no web hosting, email service or
storage account. You need [Docker Desktop](https://docs.docker.com/get-docker/)
(Windows, Mac or Linux) and a copy of this repository.

```sh
git clone <this repository> balance && cd balance
docker compose up -d
```

The first start takes a few minutes while it builds. It then makes its own
secrets, sets up the database (migrations and the app's database role, as
`pnpm db:setup` does) and starts balance at **http://localhost:3000**. Later
starts take seconds and bring the database up to date after you pull a new
version (`git pull && docker compose up -d --build`).

**Signing in.** Enter your email address on the sign-in page. Nothing is
emailed: the link is printed in the app's log instead. Show it with

```sh
docker compose logs app
```

and open the last "Sign-in link" in your browser. The first account is yours;
add others under Settings, Members (they get their links the same way). To
email links instead, put `AUTH_RESEND_KEY` and `AUTH_EMAIL_FROM` in a `.env`
file next to `docker-compose.yml` (see [Resend](#3-set-up-sign-in-email-resend)).

**Your data** lives in two Docker volumes that survive restarts and upgrades:
`balance-db` (the books) and `balance-data` (receipts, year-end packages and
the generated secrets). `docker compose down` stops balance and keeps both.
Back them up like any important file; losing `balance-data` means re-entering
connected-source logins and AI keys, and losing the receipts. Adding `-v` to
`docker compose down` deletes both volumes for good.

**Settings** go in a `.env` file next to `docker-compose.yml`, using the names
in [.env.example](.env.example). The ones the Docker setup reads:

| Setting | Default | What it does |
| --- | --- | --- |
| `DEMO_MODE` | off | `on` offers a year of made-up sample books at the end of onboarding |
| `SIGNUP` | invite | `open` lets anyone who can reach it create an account |
| `BALANCE_PORT` | 3000 | the port on this computer |
| `APP_URL` | http://localhost:3000 | the address you open it at, if not that |
| `AUTH_RESEND_KEY`, `AUTH_EMAIL_FROM` | empty | email sign-in links instead of logging them |
| `POSTGRES_PASSWORD` | balance | the database owner's password; set it before the first start |

**What works offline:** everything you enter yourself. Payments and expenses,
receipts (stored on disk and read on your own machine), importing CSV
files and Microsoft Money, Quicken or OFX history, reports, sales tax,
practitioners, packages, gift cards, the year-end package, and demo mode.

**What needs the internet or more setup:**

- **AI helpers** call the provider you add a key for under Settings, AI. They
  stay off until you do, and balance works fully without them.
- **Square and Plaid feeds** need the provider's keys (see
  [Optional extras](#optional-extras)) and an internet connection. Their
  webhooks can't reach a computer at home, so new activity arrives with the
  daily sync (the `cron` container runs it at 11:00 UTC) or when you press
  Sync now under Settings, Sources, rather than within minutes.
- **Connected assistants (MCP)** and **share links** for the year-end package
  only work for people who can reach this computer's address.

Running it for other people on your network or the internet is possible, but
then put it behind HTTPS, set `APP_URL` to that address, add a Resend key so
links aren't in the log, and change `POSTGRES_PASSWORD`. For a shared copy,
[hosting it](#host-your-own-copy) is simpler.

## Try it on your own machine

For working on the code itself.


You need [Node.js](https://nodejs.org) 22, [pnpm](https://pnpm.io/installation)
10, and [Docker](https://docs.docker.com/get-docker/) for a local Postgres (or
any Postgres 16+ you already have; see the note below).

```sh
git clone <this repository> balance && cd balance
pnpm install
docker compose up -d db     # Postgres on localhost:5432
pnpm env:init --local       # writes .env.local with generated secrets and demo mode on
pnpm db:setup               # tables, security rules and the app's database role
pnpm dev
```

Open http://localhost:3000 and sign in with any email address. No email is
sent locally: the sign-in link is printed in the terminal running `pnpm dev`.
Open it, go through onboarding, and leave "Fill this business with sample data"
checked on the last step to get about a year of made-up books to click through.

Receipts and year-end packages are saved in `.data/files` in the repository
folder (`FILE_STORAGE_DIR`), so nothing else is needed locally.

**Using your own Postgres instead of Docker:** create an empty database and an
owner role that can create roles, then set `DATABASE_URL_OWNER` to it and
`DATABASE_URL` to `postgres://ledger_app_login:<any password>@<same host>/<same db>`
in `.env.local` before running `pnpm db:setup`. A free
[Neon](https://neon.tech) database works too.

## Host your own copy

The recommended stack, which is what balance was built and tested on. Each has
a free tier that's enough for trying it out. You'll create your own account on
each; nothing is shared with anyone else's copy.

| Piece | Recommended | What it does |
| --- | --- | --- |
| App hosting | [Vercel](https://vercel.com) | Runs the Next.js app and the daily sync job |
| Database | [Neon](https://neon.tech) | Postgres 16 or newer |
| File storage | Vercel Blob | Private storage for receipt photos and PDFs |
| Email | [Resend](https://resend.com) | Sends sign-in links |

Other hosts work if they run Next.js and Postgres; the code talks to them only
through standard connection strings and environment variables.

### 1. Get the code into your own GitHub

Fork this repository, or push a clone of it to a new repository of your own.
Vercel deploys from your copy.

### 2. Create the database (Neon)

1. Sign up at [neon.tech](https://neon.tech) and create a project (Postgres 16
   or newer, in the region closest to you; for Vercel's default region pick
   AWS US East).
2. On the project dashboard, choose **Connect** and copy the connection string.
   That's your owner connection: `DATABASE_URL_OWNER`.
3. Make the app's connection, `DATABASE_URL`: take the **pooled** connection
   string and replace the user name and password with `ledger_app_login` and a
   new password of your choosing. Letters and numbers only keeps it simple;
   `openssl rand -hex 16` makes a good one. For example:
   `postgres://ledger_app_login:Choose4LongPassword@ep-xxx-pooler.us-east-1.aws.neon.tech/neondb?sslmode=require`
4. On your machine, with the code cloned and `pnpm install` done:

   ```sh
   pnpm env:init               # creates .env.local and fills in generated secrets
   ```

   Paste both connection strings into `.env.local`, then:

   ```sh
   pnpm db:setup
   ```

   This creates every table and security rule, creates `ledger_app_login` with
   your password, and checks it can't bypass row-level security. It's safe to
   run again, and you run it again after pulling new code that adds migrations.

Don't create `ledger_app_login` in the Neon console: roles made there join an
admin group, and the app's role must not be able to skip the row-level
security that keeps each business's books separate. `pnpm db:setup` checks for
this and stops if the role has any way around it.

### 3. Set up sign-in email (Resend)

1. Sign up at [resend.com](https://resend.com), add a domain you own under
   **Domains**, and add the DNS records it shows until the domain is verified.
2. Create an API key under **API Keys** (sending access is enough).
3. Pick a sender on that domain, such as `balance <signin@yourdomain.com>`.

No domain? Use Resend's test sender, `balance <onboarding@resend.dev>`. It can
only email the address you signed up to Resend with, which is fine if you're
the only one signing in.

### 4. Deploy (Vercel)

1. Sign up at [vercel.com](https://vercel.com) and **Add New, Project**, then
   import your GitHub copy. The defaults (Next.js, pnpm) are right.
2. Before the first deploy, open **Environment Variables** and add these, using
   the values from your `.env.local` for the generated ones:

   | Name | Value |
   | --- | --- |
   | `DATABASE_URL` | the `ledger_app_login` connection string from step 2 |
   | `AUTH_SECRET` | from `.env.local` |
   | `CONNECTION_SECRETS_KEY` | from `.env.local` |
   | `CRON_SECRET` | from `.env.local` |
   | `AUTH_RESEND_KEY` | your Resend API key |
   | `AUTH_EMAIL_FROM` | your sender, e.g. `balance <signin@yourdomain.com>` |
   | `DEMO_MODE` | `on` if you want the sample data offer; leave it out for real use |
   | `SIGNUP` | `open` to let anyone create an account; leave it out to keep it invite-only (see [Who can sign up](#who-can-sign-up)) |

   Don't add `DATABASE_URL_OWNER` to Vercel. The deployed app should never hold
   the owner role.
3. Deploy. When it's done, open the **Storage** tab, create a **Blob** store
   with **private** access, and connect it to the project. That sets
   `BLOB_READ_WRITE_TOKEN`. Redeploy so the app picks it up.
4. Open your site, sign in with your email, and go through onboarding. The
   first account on a new copy is always let in, so do this before you share
   the address.

Optional: add your own domain under **Settings, Domains**, and set `APP_URL`
to it if you'll connect a card processor or bank feed.

### Who can sign up

Signing in is by emailed link, and the same link creates a new account. Then
the person goes through onboarding and sets up their own business. You choose
who may do that with `SIGNUP`:

- **Invite-only (the default, `SIGNUP` left out):** the first account on your
  copy, anyone an owner adds under **Settings, Members**, and the addresses in
  `SIGNUP_ALLOWED_EMAILS` (addresses or whole domains such as
  `@yoursalon.com`). Anyone else who asks for a link sees the usual "check your
  email" page, but no email is sent.
- **Open (`SIGNUP=open`):** anyone can sign up, which is what you want if
  other businesses will use your copy. Share `https://<your site>/signup`.

Either way, each address can ask for 5 links an hour and each network 30, so
nobody can run up your Resend bill. People who already have an account can
always set up another business from the business picker.

### Preview deploys get their own database

Vercel builds a preview for every pull request or branch, and by default it
uses the same settings as production, including the database. Keep previews
away from real books with a Neon branch:

1. In Neon, open your project, **Branches, Create branch**, name it `preview`,
   from your main branch. It starts as a copy of production.
2. Make its app connection the same way as in step 2 above (the **pooled**
   string for the `preview` branch, with `ledger_app_login`). On a branch the
   role already exists with production's password; to give previews a
   different one, run `ALTER ROLE ledger_app_login PASSWORD '...'` in that
   branch's SQL editor.
3. In Vercel, edit `DATABASE_URL` so it applies to **Production** only, then
   add a second `DATABASE_URL` for **Preview** with the branch's string.
4. When new code adds migrations, run `pnpm db:setup` for the `preview`
   branch too (set `DATABASE_URL_OWNER` and `DATABASE_URL` in `.env.local` to
   that branch's strings for the run). To start previews over from a fresh
   copy of production, use **Reset from parent** on the branch in Neon.

Previews still share the Blob store, so don't delete receipts from a preview.

### Optional extras

- **Card processor and bank feeds (Square, Plaid):** only needed if a business
  connects them. Create developer apps with each, then set the variables in
  the Optional section of [`.env.example`](.env.example). Their sandbox modes
  work with fake data.
- **AI (optional):** nothing to set up on the server, and balance works fully
  without it. A business that wants the helpers adds its own AI provider key
  in balance under **Settings, AI, Helpers and AI keys**; connecting an
  assistant app needs no key at all.
- **Daily sync:** `vercel.json` schedules `/api/cron/sync` once a day; Vercel
  runs it automatically with `CRON_SECRET`.

### Updating

Pull the latest code into your copy, run `pnpm db:setup` with your
`.env.local` (it applies only new migrations), then push so Vercel redeploys.
Run the database step first, since new code can depend on new tables.

## How it works

| Path | What it is |
| --- | --- |
| `db/migrations` | Hand-written SQL migrations (RLS, triggers, checks). See `db/README.md`. |
| `src/core` | Canonical types, adapter interface, ledger pipeline, reports. Knows no platform. |
| `src/adapters` | One module per source (manual entry, CSV import, a card processor, a bank feed, AI providers, OCR). The only code that may name a platform. |
| `src/app` | The Next.js app: sign-in, onboarding, payment and expense entry, review inbox, money sources, reports, settings. |
| `scripts/` | `env:init` and `db:setup`. |
| `docs/` | Default categories and questions for the tax preparer. |

### Money sources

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
- CSV exports are read through saved formats (a column mapping per kind of
  export). The import page lists them; each can be renamed, pointed at new
  column names when an export changes, or removed. Changes apply to files
  imported afterwards, and a change to the columns that identify rows asks
  first, since files already imported would otherwise come in again.
- Gift cards sold and spent through the card processor are linked to their
  card (by the last four digits of its number only), so the Balances owed
  report can show what's left on each card. Square connections made before
  this was added keep syncing without card links until the owner reconnects
  under Settings, Money sources, which asks for the extra gift card
  permission.
- See `.env.example` for the source keys each adapter needs. Fixtures and tests
  use fake sandbox-shaped data only.

### Bringing in history from another program

Onboarding asks "Are you bringing records over from another program?" Picking
a program adds a "Bring in your history" step to Settings, Money sources and a
reminder on Today; "No, I'm starting fresh" hides it. The screen is at
Import, Bring in your history (`/b/<id>/import/history`). It reads QIF, OFX/QFX and QuickBooks report CSVs.

- **Microsoft Money** (including Money Plus Sunset): File, Export, Loose QIF,
  one file per account, named after the account. Money has no transaction CSV
  export, and it can't export loan or investment accounts.
- **Quicken**: File, Export, QIF File, with All Accounts or one account.
- **Banks and card issuers**: OFX or QFX statement downloads. These carry no
  categories, so their lines wait in the inbox.
- **QuickBooks** (Online or Desktop) has no QIF export. Run the Transaction
  Detail by Account report for all dates, filtered to the bank and credit card
  accounts, and export it as CSV. Each account section becomes an account, and
  the Split column becomes the category (or a transfer, when it names another
  bank or card account in the file). Which way money moved comes from the
  transaction type, so card sections that show charges as positive amounts
  read correctly. Rows marked "-Split-" wait in the inbox.

How it works (`src/adapters/history`, `src/core/history.ts`):

1. balance reads the files and lists every account and every category in them
   (for example "Bills:Telephone"), with how many transactions and the totals.
   It guesses a match from the names; the person confirms each one.
2. Each account goes to an existing balance account, a new one, or is left out
   (personal accounts). Each category becomes a balance category, "transfer
   between my own accounts", "owner draw", "not business", or "leave in the
   inbox". Transfers (`[Account]` in QIF) default to transfers.
3. Every transaction comes in as a bank line, and then, from those choices, is
   recorded as an expense or client payment matched to that line, or set aside
   with the reason. Splits become multi-category expenses. A split that mixes
   business and personal, or anything not clear-cut, stays in the inbox.
4. Choices are saved, so the next file only asks about new categories. The
   same file brought in twice adds nothing. Opening balances, investment
   transactions and addresses are never brought in, and long numbers in payees
   and memos are masked.

Dates are read in whatever order the program wrote them (the order is worked
out from the whole file, or picked on the screen), and amounts with either a
decimal point or a decimal comma. Files are up to 5 MB each.

### Assistance

Optional AI helpers, all off until the owner turns them on in onboarding or
Settings, AI. With a helper off, or with no key that can do its job, its
button doesn't appear and the rest of the screen works as usual. Each business brings its own key for each provider; keys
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

#### Reading receipts

"Fill in from the receipt" on a new expense, and "Check against expense" on a
saved one (`src/core/receipt-reading.ts`):

1. balance reads the receipt's text on its own server: OCR for JPEG, PNG and
   WebP photos, the text layer for PDFs (`src/adapters/ocr`). HEIC can be stored
   but not read yet.
2. The text is redacted, and balance lists every amount, date and name on it
   (`src/core/receipt-candidates.ts`).
3. A `choose` model picks the total, date and vendor among those options, with a
   confidence for each. Picks under 0.7 go to an `extract` model with the same
   redacted text, plus the photo only when the owner turned on sending photos.
4. The result is an `ai_suggestions` row. Saving the expense marks it accepted
   (or rejected if the person changed the total or date); on a saved expense, a
   person says whether the reading was right. It never edits an expense.

#### Category suggestions and column guesses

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

#### Ask your books

"Ask about your books" on the Reports page (`src/core/ask.ts`) answers a
question from the business's own reports, for owners and bookkeepers when the
helper is on:

1. The question is redacted, so a client's name becomes their code.
2. A small `extract` model picks up to three of the read-only report tools the
   assistants use (profit and loss, entries, payments, missing receipts, sales
   tax, tax lines, categories) and their period. It doesn't see any data.
3. balance runs them as the person asking, under row-level security.
4. A large `extract` model answers from those rows only, quoting amounts as
   they appear and never adding them up itself.
5. Every amount in the answer must appear in the rows. If one doesn't, the
   answer is held back and only the rows are shown. Questions that depend on a
   tax rule are pointed to the tax preparer. Client codes are turned back into
   names on balance's side for the person asking.

### Connected assistants (MCP)

Assistants can read a business's books over the Model Context Protocol at
`/api/mcp` (Streamable HTTP, stateless JSON). An assistant always acts as one
member in one business, so row-level security still applies, and front desk
staff can't connect one. Client names come back only as codes such as
"Client 4F2A" (`find_client` looks one up).

- A connection reads, or reads and records (owners and bookkeepers only, chosen
  on the consent screen or when making a token). Recording tools add expenses
  and payments, turn bank lines into expenses and change categories. Each change
  is listed in `assistant_changes` and in Settings, AI, Connected assistants, where
  a person can undo it (payments and expenses are voided, categories put back).
  There are no tools for tax settings, mappings, members or connections.
- Ready-made prompts (month-end review, sorting bank lines, chasing receipts, a
  summary for the preparer) are offered through MCP prompts.
- Limits: 120 calls a minute per connection (30 that record), 20 client
  registrations an hour and 60 token requests a minute per address.

- Assistant apps sign in with OAuth 2.1: balance is its own authorization
  server (`/.well-known/oauth-authorization-server`, dynamic client
  registration at `/api/oauth/register`, PKCE S256 required, consent screen at
  `/oauth/authorize` where the member picks the business). Access tokens last
  an hour; refresh tokens rotate.
- Scripts and headless agents use a personal access token from Settings,
  Connected assistants, sent as `Authorization: Bearer`.
- Only SHA-256 hashes of tokens and codes are stored. Removing a connection,
  or the member losing access, stops it at once. Each call is marked
  `assistant:<grant id>` in `app.via` for the audit log.

#### Skills pack

Settings, AI, Connected assistants has a "Download the skills pack" zip
(`src/core/skills.ts`): one folder per skill with a SKILL.md, for assistant
apps that load skills. They cover closing a month, sorting bank lines,
chasing receipts, the preparer summary, a sales tax check and recording from
notes. Each uses only the connector's tools, quotes balance's totals, and
lists tax-rule questions for the preparer. The two that record ask the person
to confirm first and use `request_id`, and a test checks every tool a skill
names exists.

### Installing it as an app

balance is a progressive web app. Open it in a browser, then:

- **iPhone or iPad (Safari):** Share, then Add to Home Screen.
- **Mac (Safari):** File, then Add to Dock. **Chrome or Edge:** the install
  button at the end of the address bar.
- **Android (Chrome):** the menu, then Install app.

It then opens in its own window with the three-stones icon, a launch screen
in light or dark, and shortcuts on a long press of the icon (Record a
payment, Add an expense, Inbox). An installed app on an iPhone or Mac keeps
its own sign-in apart from Safari, so every sign-in email also carries a
short code to type in the app instead of tapping the link.

The service worker (`public/sw.js`) keeps only the app's own code, styles,
fonts and icons on the device, plus a static offline screen. It never keeps
pages or anything from your books. Browsers only allow it on https or
`localhost`, so a copy opened at a plain `http://` network address still
works, just without installing.

**Working offline.** If the connection drops while a payment or expense
form is open, saving keeps the entry (and its receipt photo) on the device
and says so. With no connection at all, the offline screen offers a quick
payment (amount, what for, how paid) or a quick expense (vendor, category,
amount, note, receipt). Entries send themselves when the app is opened or
the connection comes back (`src/lib/offline-queue.ts`). They can't double:
each carries the entry id its form made, and the ledger treats a repeat of
that id as the same entry. They're never dropped quietly: one the server
refuses stays with the reason until someone discards it. The only other
thing kept for offline use is each business's name, currency and expense
category names, forgotten on sign-out.

**Notifications.** Under Settings, Notifications, each member can turn on
notifications for a device and choose what to hear about: new things in the
Inbox (checked after the daily sync, only when something is new) and a
year-end package finishing. They go through Web Push, the browser's own
free push service, signed with this copy's VAPID keys (`VAPID_PUBLIC_KEY`,
`VAPID_PRIVATE_KEY`; `pnpm env:init` and the Docker setup make them, or run
`node scripts/vapid-keys.mjs`). Without the keys, notifications are simply
off. They say what kind of thing is waiting, never amounts, clients or
vendors. On an iPhone or iPad they work once balance is on the Home Screen.

Icons and launch screens are drawn by
`node scripts/make-app-icons.mjs` (needs Playwright installed globally).

### Demo mode

For showing balance before anyone uses it for real. Set `DEMO_MODE=on` and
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

### Tests

- `db/tests/run.sh` with `SCRATCH_DATABASE_URL` set: migrations plus SQL tests for RLS and integrity.
- `pnpm test` with `TEST_DATABASE_URL` and `TEST_APP_DATABASE_URL`: unit, adapter contract and report tests.
- CI runs both against Postgres 16 on every pull request.

## Security and support

Found a security problem? Please report it privately; see [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE).
