# two pans

Tax-ready bookkeeping for small businesses: wellness centers, massage
studios, salons and barbers, nail and lash studios, fitness studios,
photographers and designers, home-based practices, people who sell apps
or other digital products, and people who sell on marketplaces such as
eBay, Etsy, Poshmark and Amazon. Record payments and expenses, sort bank lines,
send invoices, and hand your tax preparer clean reports at year end.
Onboarding asks how the business works and turns features on or off to
match, so you only see what fits.

Built with Next.js and TypeScript on Postgres, with row-level security keeping
each business's books separate.

**AI is optional.** Every feature works without it, and there's nothing to set
up on the server. The AI helpers stay off until an owner turns one on and adds
their own provider key, and nobody can reach the books through an assistant
until someone connects one. All of it lives in one place: **Settings, AI**.

> **Not tax advice.** two pans records and organizes numbers. Anything that
> depends on a tax rule is left as a question for your tax preparer. Use it at
> your own risk; see [LICENSE](LICENSE).

> **Not yet tried with real keys:** the automatic connections (Square and
> Stripe for card payments, Paddle, the App Store, eBay, Etsy, and Plaid for
> bank feeds)
> and the AI helpers are built and tested against fake data only. Expect
> rough edges if you turn them on. Entering money yourself and importing
> files don't depend on them.

- [What two pans does](#what-two-pans-does): a quick tour
- [Get started](#get-started): step-by-step guides for people new to all of this
- [Where your money comes from](#where-your-money-comes-from): what syncs by itself and what you upload
- [Work on the code](#work-on-the-code)
- [Settings reference](.env.example)
- [How it works](#how-it-works)

## What two pans does

A quick tour of what you'll find once you're signed in. All of it works
without AI and without connecting any outside service.

| Today, light | Today, dark |
| --- | --- |
| ![Today on a computer in light mode: what came in today and the day's payments](docs/images/desktop-today-light.webp) | ![The same screen in dark mode](docs/images/desktop-today-dark.webp) |

| On a phone | Profit and loss |
| --- | --- |
| <img src="docs/images/phone-today-light.webp" width="280" alt="Today on a phone: what came in today, a swipeable Inbox question, and the tabs and plus button at the bottom"> | ![Profit and loss for a month in dark mode: what you kept, what came in and what went out](docs/images/desktop-pnl-dark.webp) |

<sub>Every name and number in these pictures is made-up sample data.</sub>

- **Fits your business.** Onboarding asks what kind of business it is:
  massage, spa or wellness; hair salon or barber; nails, skin, lashes or
  brows; fitness, yoga or pilates; photography, design or creative work;
  another personal service; apps, software and digital products; or selling
  on online marketplaces. It then
  asks what else the business does, because one business can do several
  kinds of work (say, a company that sells apps and also does photography).
  The menu, categories and questions cover every kind you pick. Separate
  companies are separate businesses in two pans, each with its own books.
  Change any of this later under **Settings, About the business**.
- **Everyday money.** Record payments and expenses (with a receipt photo or
  PDF), match deposits to the bank, and sort whatever is left in the
  **Inbox**. Bring in bank downloads and other CSV files, and your history
  from Microsoft Money, Quicken or QuickBooks.
- **Invoices and money owed.** Send numbered invoices with a due date and,
  if you need it, sales tax. Your client opens one through a private link,
  without signing in, and can download a PDF. **Invoices** shows what's owed,
  by whom and how late. Invoices show your own payment instructions; there's
  no pay-by-card button yet.
- **App and digital product sales.** App Store and Google Play monthly
  reports, Stripe and Paddle come in with the store's cut and the tax it kept
  split out, and each payout ties to your bank. **Profit and loss by app**
  shows what each app made and cost. App businesses open on a "month so far"
  home screen.
- **Marketplace sales.** Reports from Amazon KDP, Amazon Seller Central,
  Poshmark, Mercari, eBay and Etsy come in with each marketplace's fees,
  shipping labels and the sales tax it collected split out, and each payout
  ties to your bank. eBay and Etsy can also come in on their own. Track
  **Items** you buy or make with what they cost, so cost of goods sold counts
  when each one sells. **Profit by marketplace**, **Profit by item** and a
  1099-K tie-out show where the money came from.
- **Reports.** Profit and loss (beside the last period or the same period
  last year, or month by month), sales tax by place, payouts, balances owed,
  a **cash forecast** with what's "safe to spend", **recurring costs**, and
  a summary of **last week** that can arrive by email every Monday.
- **Double-entry books.** A **balance sheet**, **trial balance**, **general
  ledger** and **journal**, worked out from the same records as the profit
  and loss, so the two can't disagree. Post opening balances and adjustments
  by hand; see [The books](docs/the-books.md).
- **Year end.** A package for your tax preparer with the questions two pans
  saved for them, and a **lock** on a finished year so nothing changes it by
  accident.
- **Receipts by email.** Forward receipts to a private address and they wait
  in two pans to become expenses (needs a little setup; see
  [Receipts by email](#receipts-by-email)).
- **On your phone.** two pans installs as an app, saves entries when you're
  offline and sends them later, and can notify you when something needs you.
  Four tabs at the bottom (**Today**, **Activity**, **Reports** and **More**)
  and a **+** for a new payment or expense. Swipe between Inbox questions
  on Today. Choose **Split payment** under **Paid by** to use two methods.
- **Light or dark.** Choose **Light**, **Dark** or **Auto** (follow your
  device) under **Settings, Appearance**. On a computer, **Search** at the
  top, or Ctrl+K (Cmd+K on a Mac), jumps to any page.
- **Sign in your way.** An emailed link, a passkey (Face ID, Touch ID or
  Windows Hello, nothing to set up), or Google if whoever runs your copy
  turns it on. See [Sign-in](#sign-in).

## Get started

There are two ways to run two pans. Both are free to start, and both have a
step-by-step guide written for someone who has never installed developer
tools or put a website online. Each guide says exactly what to install, which
accounts to make, where to click, and what you should see when a step worked.

| | **On your own computer** | **Online** |
| --- | --- | --- |
| Guide | [Run two pans on your own computer](docs/setup/run-on-your-computer.md) | [Put two pans online](docs/setup/host-it-online.md) |
| Good for | Trying it out, or one person keeping their own books on one computer | A business where people use it from phones and other computers |
| You install | Docker Desktop and Git | Nothing. You paste one key, from Resend |
| Accounts you make | None | GitHub, Vercel and Resend (email, free, no domain needed); the button adds Neon (database) for you |
| Optional | | A domain name you own, so sign-in emails can go to staff too |
| Time the first time | About an hour, mostly downloads | 15 to 30 minutes |
| Sign-in links | Shown in two pans' log, not emailed | Emailed, with a short code |
| Also | Passkeys (Face ID, Touch ID); Google if you add it | Passkeys; Google if you add it (free, about 10 minutes) |
| Opens from | That computer only, while it's on | Anywhere, on any device, and installs as an app |
| Square and Plaid feeds | Once a day or on "Sync now" | Within minutes |
| Stripe, Paddle, App Store, eBay and Etsy feeds | Once a day or on "Sync now" | Once a day or on "Sync now" |
| Backups | Up to you (the guide shows how) | Your database provider keeps a recent history |
| Updates ([guide](docs/setup/updating.md)) | Two commands; the database updates itself on start | A button on GitHub; the database updates itself on deploy |

**Limits of running it on your own computer**, in short: two pans only runs
while that computer is on and Docker Desktop is open; other devices can't
install it or reach it away from home; nothing is emailed; Square and Plaid
feeds update daily (11:00 UTC, if it's running then) or when you press Sync
now, because they can't reach a home computer to send updates; AI assistants
on the web, such as Claude or ChatGPT, can't connect to it; and year-end
share links only open on that computer. Everything you enter yourself works
without the internet. The [guide](docs/setup/run-on-your-computer.md#what-you-give-up-by-running-it-at-home)
explains each.

**Online**, you make a GitHub account and a free Resend account (for
sign-in emails; no domain needed), then press the button below. It makes your
Vercel account, copies two pans into your GitHub account, and adds the
database (Neon) and receipt storage for you. The only thing you paste is your
Resend key. Each deploy sets up the database itself, and two pans works out
its own secret keys. [The guide](docs/setup/host-it-online.md) walks
through each screen.

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2Fjustinheinze%2Ftwopans&project-name=twopans&repository-name=twopans&env=RESEND_API_KEY&envDescription=Your%20Resend%20API%20key%2C%20for%20sign-in%20emails.%20The%20free%20plan%20with%20no%20domain%20is%20fine.&envLink=https%3A%2F%2Fresend.com%2Fapi-keys&stores=%5B%7B%22type%22%3A%22integration%22%2C%22integrationSlug%22%3A%22neon%22%2C%22productSlug%22%3A%22neon%22%2C%22protocol%22%3A%22storage%22%7D%2C%7B%22type%22%3A%22blob%22%2C%22access%22%3A%22private%22%7D%5D)

After signing in, [Your first steps in two pans](docs/setup/first-steps.md)
covers setting up your business, sample data, bringing in your history from
**Microsoft Money**, Quicken, QuickBooks or bank downloads, and installing it
as an app. [Updating two pans](docs/setup/updating.md) explains how to get
newer versions later; your books carry over.

Who can sign up: every copy is **invite-only** unless you set `SIGNUP=open`.
The first account on a new copy is let in and becomes its owner, and owners
add others under Settings, Members. See
[Who can sign up](docs/setup/host-it-online.md#who-can-sign-up).

## Where your money comes from

The [two pans docs site](https://balance.marluni.com/) has the setup
guides and a page for each money source (the same pages live in `docs/`).
[Money sources](docs/sources/index.md) explains every place two pans can bring
money in from: which ones sync by themselves, which ones need a report
uploaded (and how to download it), what you need to set each one up, and how
often. In short:

- **Syncs by itself:** Square, a bank and card feed (Plaid), Stripe, Paddle,
  the App Store, and eBay and Etsy with your own free developer keys.
- **Upload a report, usually monthly:** Amazon KDP, Amazon Seller Central,
  Google Play, Poshmark, Mercari, and bank or card CSV files. These companies
  don't offer a feed two pans can use, so a two-minute monthly upload is the
  way in. Nothing is ever counted twice.
- **Once, when you switch:** Microsoft Money, Quicken and QuickBooks history.

## Work on the code

For developers changing two pans itself. Everyone else, see
[Get started](#get-started).


You need [Node.js](https://nodejs.org) 22, [pnpm](https://pnpm.io/installation)
10, and [Docker](https://docs.docker.com/get-docker/) for a local Postgres (or
any Postgres 16+ you already have; see the note below).

```sh
git clone <this repository> twopans && cd twopans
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

## How it works

| Path | What it is |
| --- | --- |
| `db/migrations` | Hand-written SQL migrations (RLS, triggers, checks). See `db/README.md`. |
| `src/core` | Canonical types, adapter interface, ledger pipeline, reports. Knows no platform. |
| `src/adapters` | One module per source (manual entry, CSV import, history files, card processors, app stores and resellers, a bank feed, emailed receipts, AI providers, OCR, file storage). The only code that may name a platform. |
| `src/app` | The Next.js app: sign-in, onboarding, payment and expense entry, invoices, review inbox, money sources, reports, settings. |
| `scripts/` | `env:init`, `db:setup`, the Vercel build (`vercel-build.mjs`, which runs `db:setup` on production deploys) and settings derived from the owner connection (`derived-env.mjs`). |
| `docs/` | The beginner setup guides (`docs/setup`), default categories and questions for the tax preparer. |
| `DESIGN.md` | The look ("Glow"): colors, type, spacing and components, for anyone changing screens. |

### Business types and the menu

Onboarding's first questions are the business type and the other kinds of
work the same business does (`business_profiles.business_type` and
`also_does`). Each kind adds its starting categories and wording (the main
type keeps its own names), and `src/core/menu.ts` works out from the answers
which pages a business is offered: the People page (named for the work, such
as Practitioners, Stylists or Contractors) only when someone besides the owner
does the work, the Tips report only for appointment work with a team, Packages and Gift
cards only when they're sold, Home and mileage only for work at home or on
the road, Invoices for creative and app work or anyone paid by transfer
(or anyone who has sent one), the app reports for app businesses, and Items with the marketplace reports
for marketplace sellers who buy or make what they sell. The side menu, the Reports list and the
year-end package all use it. A page left off the menu keeps its records and
still opens by its address.

Settings, About the business changes the type, the other kinds of work, who
does the work, what's sold and where the work happens. A new kind adds its
categories and keeps the old ones.

One business in two pans is one set of books and one tax return form. A
company that sells apps and also does photography is one business with two
kinds of work; two separate companies are two businesses, and the business
name at the top switches between them.

### Sign-in

Each way in is optional, and the sign-in page shows only the ones that are
set up (`src/lib/signin-methods.ts`):

- **Emailed links**, with a short code for installed apps, when
  `AUTH_RESEND_KEY` (or `RESEND_API_KEY`, which the Deploy button asks for) is
  set.
- **Google** when `AUTH_GOOGLE_ID` and `AUTH_GOOGLE_SECRET` are set. Steps in
  [Sign in with Google](docs/setup/host-it-online.md#sign-in-with-google-optional).
- **Passkeys** are always on and need no settings. Each person adds one under
  Settings, Sign-in and passkeys after their first sign-in.
- With neither email nor Google, the link is printed in the log (always in
  `pnpm dev`; in a production build only with `SIGNIN_LINK_IN_LOGS=on`, which
  the Docker setup uses).

Invite-only is checked by email address for every method, so a Google
account that isn't invited is turned away too.

### Money sources

For what each source needs and how often, written for the people using it, see [Money sources](docs/sources/index.md). This section covers how they work inside.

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

### App stores and resellers

For businesses that sell apps, software or digital products. Onboarding asks
which stores and resellers they sell through and the store's commission, and
skips the appointment questions (gift cards, packages, tips, HSA/FSA, room
renters).

- **App Store** (`src/adapters/apple`): with a team API key from App Store
  Connect (Finance role), each month's financial report and sales summary
  download on their own. Or bring in the monthly files under Import, Bring in store or
  reseller reports.
- **Google Play** (`src/adapters/google-play`): upload the monthly earnings
  report from Play Console on the same screen.
- **Stripe** (`src/adapters/stripe`): a restricted, read-only key brings in
  payments, refunds, fees and payouts. With read access to Checkout Sessions,
  Invoices and Products as well, each sale names its product and splits out
  the sales tax Stripe added, with where the customer was.
- **Paddle** (`src/adapters/paddle`): the payout reconciliation report, read
  automatically with an API key or uploaded by hand.

Each sale becomes a payment with the store's commission and any tax it
collected or kept as separate lines, and each payout ties to the cent, so
it matches the bank deposit (and moves to the bank's date when matched).
On a cash basis, store and reseller sales count when the payout arrives.
They stay off the sales tax report's own sales, since the store collected
that tax, and the Payouts report shows them at gross for the 1099-K
tie-out. On accrual, a yearly subscription counts a month at a time.

The first sale of a product makes an app of that name; in-app purchases and
subscriptions join the app they're sold in. Reports, Profit and loss by app
shows each app's
income and costs plus what's shared, built from the same entries as profit
and loss so the columns add up. An expense, or every expense from a vendor,
can be tied to an app.

### Marketplace sellers

For people who sell on online marketplaces, as their main work or beside
another kind of work. Onboarding asks which marketplaces, what's sold there
(things bought to resell, things made, or work a marketplace pays royalties
on) and whether personal things go through the same accounts, and skips the
front-desk questions. Its categories include items sold, shipping charged,
royalties, marketplace fees, shipping labels and packaging, with inventory
purchases kept off the profit and loss (migration `0038_marketplace`).

- **Report uploads** under Import, Bring in store or reseller reports: the
  Amazon KDP Payment Report (spreadsheet or CSV; royalties count when paid,
  with tax withheld noted for the preparer), the Amazon Flat File V2
  settlement report, the Poshmark My Sales Report, the Mercari sales report,
  the eBay transaction report and the Etsy monthly statement. Each order,
  refund, charge and payout is kept once, so overlapping reports add nothing
  twice.
- **eBay and Etsy feeds** (`src/adapters/ebay`, `src/adapters/etsy`): the
  seller makes their own developer app with eBay (Finances API) or Etsy (Open
  API v3), enters its keys under Settings, Money sources, and signs in there;
  the page shows the callback address to register. A feed starts the day
  after the last report already brought in. eBay sellers in the EU and UK
  keep using the report. **Not yet tried with real accounts.**
- **Items and cost of goods sold** (Items, migrations `0039_items` and
  `0040_listings`): items and lots with what they cost (a lot's price split
  by weight). A sale keeps its listing title and code and takes the oldest
  item on hand with that code, or the seller picks the item. Its cost counts
  in the month it sells; what's on hand stays off the profit and loss.
  Personal items and sales stay off the books and are listed for the
  preparer.
- **Reports**: Profit by marketplace and Profit by item (columns add up to
  the profit and loss), and the Payouts report as a 1099-K tie-out per
  marketplace, with the sales tax it collected shown apart. The year-end
  package adds both tables and an inventory table (Schedule C, Part III).
  Assistants get `get_profit_by_marketplace` and `get_profit_by_item`.

Sales tax a marketplace collected is held apart and never counted as the
seller's income or sales tax owed.

### Invoices and money owed

Invoices (`src/core/invoices.ts`) bill a client for work or products:
numbered lines, an optional sales tax and a due date. An invoice is a draft,
free to change and not counted, until it's issued; then it gets its number
and its lines are fixed (void it and issue a new one to change it).

- Each invoice has a private link (`/i/<key>`) the client opens without
  signing in, with a PDF to download. With email set up, two pans can send it
  and, later, a reminder; otherwise copy the link or send the PDF yourself.
- Invoices show the business's own payment instructions, set under Invoice
  settings with the numbering and usual due date. Paying by card from the
  invoice isn't built yet.
- A payment against an invoice is an ordinary payment linked to it, so
  deposits and the bank see it like any other. On a cash basis the profit
  and loss counts the payments; on accrual it counts the invoice on its issue
  date instead and lists write-offs.
- The Invoices page shows what's owed, how late, and by which client; Today
  and the assistants see it too.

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

1. two pans reads the files and lists every account and every category in them
   (for example "Bills:Telephone"), with how many transactions and the totals.
   It guesses a match from the names; the person confirms each one.
2. Each account goes to an existing two pans account, a new one, or is left out
   (personal accounts). Each category becomes a two pans category, "transfer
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

1. two pans reads the receipt's text on its own server: OCR for JPEG, PNG and
   WebP photos, the text layer for PDFs (`src/adapters/ocr`). HEIC can be stored
   but not read yet.
2. The text is redacted, and two pans lists every amount, date and name on it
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
3. two pans runs them as the person asking, under row-level security.
4. A large `extract` model answers from those rows only, quoting amounts as
   they appear and never adding them up itself.
5. Every amount in the answer must appear in the rows. If one doesn't, the
   answer is held back and only the rows are shown. Questions that depend on a
   tax rule are pointed to the tax preparer. Client codes are turned back into
   names on two pans' side for the person asking.

### Connected assistants (MCP)

Assistants can read a business's books over the Model Context Protocol at
`/api/mcp` (Streamable HTTP, stateless JSON). An assistant always acts as one
member in one business, so row-level security still applies, and front desk
staff can't connect one. Client names come back only as codes such as
"Client 4F2A" (`find_client` looks one up).

- A connection reads, or reads and records (owners and bookkeepers only, chosen
  on the consent screen or when making a token). Recording tools add expenses
  and payments, turn bank lines into expenses, change categories, make and
  issue invoices, record money received on an invoice and attach receipts. Each
  change is listed in `assistant_changes` and in Settings, AI, Connected
  assistants, where a person can undo it (payments, expenses and invoices are
  voided, a receipt is taken off its expense, categories put back).
  There are no tools for tax settings, mappings, members or connections.
- Invoices: `list_invoices` and `get_invoice` read them; `create_invoice` saves
  a draft (or issues it when asked), `issue_invoice` numbers a draft, and
  `record_invoice_payment` records money in. An assistant can't email an
  invoice or see its client link: sending stays with a person. Writing one off
  and voiding one it didn't make are left to a person too.
- Receipts: a file doesn't fit in a tool call, so `attach_receipt` returns an
  address to send it to (`curl -T receipt.jpg "<upload_url>"`,
  `/api/mcp/receipts/<key>`). The address works once, for one expense, for 15
  minutes, and only its SHA-256 is stored. The file's kind is read from its own
  bytes (JPEG, PNG, HEIC, WebP or PDF, up to 10 MB; hosting may cap a request
  lower, 4.5 MB on Vercel). Needs file storage to be set up.
- Ready-made prompts (month-end review, sorting bank lines, chasing receipts, a
  summary for the preparer) are offered through MCP prompts.
- Limits: 120 calls a minute per connection (30 that record), 20 client
  registrations an hour and 60 token requests a minute per address.

- Assistant apps sign in with OAuth 2.1: two pans is its own authorization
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
notes. Each uses only the connector's tools, quotes two pans' totals, and
lists tax-rule questions for the preparer. The two that record ask the person
to confirm first and use `request_id`, and a test checks every tool a skill
names exists.

### Look and feel

The design is called "Glow": a calm ground with a soft colored glow in one
corner, rounded cards, and Inter with Inter Tight for titles and numbers,
both served from two pans itself. It comes in light and dark. Each person
picks Light, Dark or Auto (follow the device) under Settings, Appearance,
from the More card in the desktop menu, or on the More tab on a phone;
the choice is kept in a cookie so the first paint is already right
(`src/lib/theme.ts`).

- **Computers:** an icon menu down the left side and a top bar with the
  business switcher, Search (Ctrl+K or Cmd+K) and buttons for a new payment
  or expense. Pages sit in one centered column.
- **Phones:** four tabs at the bottom (Today, Activity, Reports, More) and a
  **+** beside them for a new payment or expense. Today leads with the day's
  total. Swipe between Inbox questions or tap Next. View all opens the
  grouped list. Activity lists payments, expenses
  and deposits by day, with Money in and Money out filters. More holds every
  other page the business uses, grouped, plus Appearance; its search button
  finds a page, or a payment or expense by name, note or amount. A new
  payment opens as a sheet that starts with a large amount, with "Same as
  before" to repeat a recent one. Settings is a list of rows, each opening a
  small sheet. The Inbox asks one question at a time, and profit and loss
  opens with a sentence and the largest lines.

The logo is a rounded tile with two half circles cut out, beside the word
"two pans" (always lowercase). [DESIGN.md](DESIGN.md) has the colors, type
and components for anyone changing screens.

### Installing it as an app

two pans is a progressive web app. Open it in a browser, then:

- **iPhone or iPad (Safari):** Share, then Add to Home Screen.
- **Mac (Safari):** File, then Add to Dock. **Chrome or Edge:** the install
  button at the end of the address bar.
- **Android (Chrome):** the menu, then Install app.

It then opens in its own window with the two pans icon, a launch screen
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
`VAPID_PRIVATE_KEY`; `pnpm env:init` and the Docker setup make them, a copy
with only `DATABASE_URL_OWNER` works them out from it, or run
`node scripts/vapid-keys.mjs`). Without the keys, notifications are simply
off. They say what kind of thing is waiting, never amounts, clients or
vendors. On an iPhone or iPad they work once two pans is on the Home Screen.

Icons and launch screens are drawn by
`node scripts/make-app-icons.mjs` (needs Playwright installed globally).

### Reports and year end

**Summaries and reminders.** Under Settings, Notifications, a member who can see
reports can ask for a summary of last week every Monday and a note when an
estimate period, a sales tax filing period or the year has ended. With email
set up (`AUTH_RESEND_KEY`), these arrive by email with the numbers; devices
with notifications on get a short note without them. Reminders never state a
due date. The same summary is always under Reports, Last week.

**Comparing periods.** Profit and loss can sit beside the previous period or
the same period a year earlier, or run month by month, and shows what was
kept in each of the last twelve months.

**Locking a finished year.** Under Export, an owner can lock the books
through a date. The database then refuses anything new or changed that is
dated on or before it, from a person, an import, a feed or an assistant,
until an owner unlocks it.

**Recurring costs.** Expenses, Recurring costs lists what comes back on a
schedule: paying the same vendor about the same amount at a steady gap puts
it there, with nothing to set up. It shows what they add up to a month, when
each is next expected, and anything worth a look: a price that changed, one
that didn't arrive, two charges close together.

**Cash forecast.** Reports, Cash forecast starts from the bank balance you
type in, adds payouts already on their way, takes off the recurring costs
expected over the next 30, 60 or 90 days, and keeps back sales tax collected,
tips owed and your own tax set-aside. What is left at the lowest point is
"safe to spend". It never guesses future sales, and the tax line is your own
rate, not a tax calculation.

### The books

`src/core/journal.ts` reads every payment, refund, fee, deposit, expense,
invoice and item as a balanced journal entry, using the same entries the
profit and loss is built from (`pnlLedger` in `src/core/reports/pnl.ts`).
The balance sheet, trial balance and general ledger are totals of those
entries, so they agree with the profit and loss by construction and nothing
is stored twice. Only what the records can't know is stored: opening
balances and entries posted by hand (`journal_entries` and `journal_lines`,
migration 0044). The database checks at commit that each one balances, never
lets a posted line change, and applies the books lock by the entry's date.
A posted entry is voided, not edited. The screens are under Reports, The
books; [docs/the-books.md](docs/the-books.md) explains them for the people
who use them.

### Running it for paying customers

Everything here is off until its settings are present, so a copy kept for
your own books is unaffected. [Charging for a hosted copy](docs/setup/charge-for-it.md)
is the guide; this is where the code is.

- **Billing** (`src/core/billing.ts`, `src/lib/billing.ts`, migration 0046).
  Each business gets a free trial, then needs a subscription. The database
  decides whether a business can be written to: with billing on, every
  transaction opens by asking `app.billing_gate`, which makes the
  transaction read-only when the trial is over and nothing is paid. So the
  rule holds for imports, feeds and assistants without any of them knowing
  about it, and reading, exporting and deleting still work. The payment
  service is behind `src/adapters/billing`; its messages are checked by
  signature and then only name a subscription, which two pans looks up for
  itself.
- **Fair-use limits** (`src/core/limits.ts`): receipt reads, invoice emails,
  receipt storage and connected feeds, counted in the database.
- **Leaving** (`src/lib/leaving.ts`, migration 0047): an owner deletes a
  business and everything in it under Settings, Your data; a person deletes
  their account, or signs out everywhere, at `/account`.
- **Terms and privacy** (`/terms`, `/privacy`), published when
  `LEGAL_OPERATOR_NAME` and `LEGAL_CONTACT_EMAIL` are set. A starting point
  for a lawyer, not legal advice.
- **The operator's page** (`/operator`, `OPERATOR_EMAILS`, migration 0048):
  who uses the copy, how each business stands and what failed lately, and
  nothing from anyone's books.
- **Health and deploys.** `/api/health` says whether the database has every
  migration this version needs. A production build that doesn't migrate the
  database itself waits for it and stops the deploy if it stays behind
  (`scripts/vercel-build.mjs`, `.github/workflows/migrate.yml`).
- **Security headers** on every response (`next.config.mjs`), and failures
  noted for the operator and optionally sent to a Sentry-style address
  (`ERROR_REPORT_DSN`).

### Receipts by email

Under Expenses, Receipts by email, a business gets a
private address. Forward a receipt to it, or give it to a vendor, and the
attached PDF or photo (or the email itself, when it has no attachment) waits
there. two pans reads a total, date and vendor off the email's words where it
can, offers an expense with the same amount and no receipt, and otherwise
starts a new expense from it. Nothing is recorded until a person says so.

It is off until whoever runs this copy sets it up, and it needs file storage
(`BLOB_READ_WRITE_TOKEN` or `FILE_STORAGE_DIR`):

1. In Resend, turn on receiving for a domain: one of your own with the MX
   record Resend shows, or the `.resend.app` address Resend gives you.
2. Add a webhook for the `email.received` event pointing at
   `https://<your address>/api/inbound/email`.
3. Set `RECEIPTS_EMAIL_DOMAIN` to that domain and `RECEIPTS_WEBHOOK_SECRET`
   to the webhook's signing secret, and redeploy.
4. `AUTH_RESEND_KEY` must be a full access key. A sending-only key can send
   sign-in links but can't read received mail.

A copy running on one computer with no public address (the Docker setup)
can't receive mail, so the screen says it isn't set up.

### Demo mode

For showing two pans before anyone uses it for real. Set `DEMO_MODE=on` and
the last onboarding step offers "Fill this business with sample data"
(checked by default). The new business then gets about a year of made-up
books: clients, payments, deposits, fees, gift cards, packages, invoices,
expenses, receipts and bank lines, shaped by the onboarding answers (no
retail answer, no product sales; cash only, no deposits; and so on). An app
business gets store months, payouts and app spending instead, and a
photography or design business gets sessions and project work. If the owner collects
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

### Speed

Screens are drawn on the server. To keep moving between them quick, and to
avoid waking a database that sleeps when idle (as Neon's free plan does),
who you are, your businesses, your role and the menu are kept on the server
per business (`src/lib/kept.ts`) until something in that business is saved.
Every write through the ledger clears what's kept for its business. Code
that writes outside the ledger calls `businessChanged` or `userChanged`
itself. Row-level security asks the role question once per query instead of
once per row on the busiest tables (`0041_cheap_row_checks`); see
`db/README.md` before writing a policy for a table that holds many rows.

What a screen costs is mostly trips to the database, so the app makes few:

- **Questions go out together.** One connection carries a screen's
  questions at once and reads the answers as they come back, instead of
  waiting on each (`atOnce` and `together` in `src/core/ahead.ts`). A read
  still runs as the signed-in person inside its own transaction, so
  row-level security sees it exactly as before. Small fixed reads, such as
  a form's lists, go as one message with their identity (`Ledger.ask`).
  When you add a read to a screen, put it beside the others in an `atOnce`
  unless it needs one of their answers.
- **Imports go in bursts.** Up to 64 records are sent before the first
  answer is read, each still inside its own savepoint, so one bad row is
  set aside without holding up the rest (`src/core/ledger.ts`). A thousand
  bank lines take about a second.
- **A link fetches its screen when it's reached for** (a mouse settling on
  it, a press beginning, the keyboard arriving), not when it scrolls into
  view (`src/components/IntentLink.tsx`). Use it wherever you'd use
  Next.js's link. A screen fetched ahead is good for 30 seconds and any
  save drops it.

`DB_PIPELINE=off` goes back to one statement per trip, for a database proxy
that can't take several at once. Neon's pooled address and PgBouncer in
transaction mode can; the tests pass through PgBouncer set up that way.

### Docs site

`docs/` is a [VitePress](https://vitepress.dev) site: `cd docs && pnpm install && pnpm dev`
to preview it. `.github/workflows/docs.yml` builds it on pull requests and
publishes it to GitHub Pages from `main`. The build also writes
[`llms.txt`](https://balance.marluni.com/llms.txt) (an index for
AI agents), `llms-full.txt` (every page in one file) and a `.md` copy of each
page. In the app, Settings, Help and docs,
the phone's More tab and each money source link to it; set `DOCS_URL` to
point them at another address. Each adapter names its page with `docsPage`,
and a test checks that the page exists.

### Tests

- `db/tests/run.sh` with `SCRATCH_DATABASE_URL` set: migrations plus SQL tests for RLS and integrity.
- `pnpm test` with `TEST_DATABASE_URL` and `TEST_APP_DATABASE_URL`: unit, adapter contract and report tests.
- CI runs both against Postgres 16 on every pull request.

## Contributing, security and support

Want to help? See [CONTRIBUTING.md](CONTRIBUTING.md).

Found a security problem? Please report it privately; see [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE).
