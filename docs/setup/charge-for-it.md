# Charging for a hosted copy

two pans is free to run for your own books, and nothing on this page applies
to that: leave these settings out and nothing is ever limited, charged for or
published.

This page is for someone who runs one copy of two pans online and lets other
businesses sign up and pay for it. It covers the free trial and subscription,
the terms and privacy pages, the page that shows you who is using your copy,
and what to check before you take the first payment.

- [What your customers get](#what-your-customers-get)
- [Step 1: Let people sign up](#step-1-let-people-sign-up)
- [Step 2: Set up Stripe](#step-2-set-up-stripe)
- [Step 3: Say who runs it](#step-3-say-who-runs-it)
- [Step 4: Name yourself the operator](#step-4-name-yourself-the-operator)
- [Step 5: Keep the database up to date on every deploy](#step-5-keep-the-database-up-to-date-on-every-deploy)
- [What each business may use](#what-each-business-may-use)
- [When something fails](#when-something-fails)
- [Before the first payment](#before-the-first-payment)

Every setting below goes where your other settings are: in Vercel under
**Settings, Environment Variables** (then redeploy), or in your `.env` file.
They are all listed with a short note each in
[`.env.example`](../../.env.example).

## What your customers get

- **A free trial for each business**, 30 days unless you change it. No card
  is asked for.
- **One plan.** They subscribe on Stripe's own checkout page, so a card
  number never reaches your copy of two pans. Subscribing early doesn't cost
  them the rest of the trial: the first payment is taken when the trial ends.
- **A page to manage it**, also Stripe's: change the card, download invoices,
  cancel.
- **Read-only, never locked out.** A business whose trial has ended, or whose
  subscription was cancelled, can still be opened and read. Everything can
  be downloaded under **Export**, the year-end package included, and the
  business can be deleted under **Settings, Your data**. Nothing new can be
  recorded until someone subscribes, and then it opens up exactly as it was.
- **A grace period when a card fails.** While Stripe is still retrying a
  payment the business stays open and the owner sees a line asking them to
  check the card.

Billing is for each business, not each person. Someone with two businesses
has two trials and two subscriptions; members they invite pay nothing.

The database decides whether a business can be written to, on every save,
so it holds for imports, the daily sync and connected assistants as well as
the screens.

## Step 1: Let people sign up

A new copy is invite-only. Set `SIGNUP` to `open` so any business can create
an account, and share `https://<your address>/signup`. See
[Who can sign up](host-it-online.md#who-can-sign-up).

Sign-in emails have to reach people other than you, so finish
[Send sign-in emails to other people](host-it-online.md#send-sign-in-emails-to-other-people)
first.

## Step 2: Set up Stripe

You need a [Stripe](https://stripe.com) account. Do all of this in **test
mode** first, try it, then repeat it in live mode.

1. **Make the product and its price.** In the Stripe Dashboard, **Product
   catalog**, **Add product**. Give it a name your customers will recognize,
   and a **recurring** price, monthly, for example $12.95. Save it, open the
   price, and copy its ID. It starts with `price_`.
2. **Copy a secret key.** **Developers**, **API keys**. The secret key starts
   with `sk_`. A restricted key is better: it needs to write Customers,
   Checkout Sessions and Customer portal sessions, read and write
   Subscriptions, and read Prices.
3. **Add the webhook.** **Developers**, **Webhooks**, **Add endpoint**. The
   address is `https://<your address>/api/billing/webhook`. Choose these
   events: `checkout.session.completed`, `customer.subscription.created`,
   `customer.subscription.updated`, `customer.subscription.deleted`,
   `customer.subscription.paused`, `customer.subscription.resumed`,
   `invoice.paid` and `invoice.payment_failed`. Save it and copy its signing
   secret, which starts with `whsec_`.
4. **Turn on the customer portal.** **Settings**, **Billing**, **Customer
   portal**. Allow customers to update their payment method, see their
   invoices and cancel. Cancelling at the end of the paid period is the kind
   choice: they keep what they paid for.
5. **Add three settings** to your copy of two pans, then redeploy:

   | Setting | Value |
   | --- | --- |
   | `BILLING_STRIPE_SECRET_KEY` | the key from step 2 |
   | `BILLING_STRIPE_PRICE_ID` | the price ID from step 1 |
   | `BILLING_STRIPE_WEBHOOK_SECRET` | the signing secret from step 3 |

Billing turns on only when all three are set. With one or two, it stays off
and the server log says which is missing.

Optional settings:

- `BILLING_TRIAL_DAYS`: how long the free trial is. The default is 30.
- `BILLING_STRIPE_TAX`: `on` has Stripe work out and collect sales tax or VAT
  on the subscription. Set up Stripe Tax in the Dashboard first, and ask your
  own accountant where you have to collect.
- `BILLING_PROMO_CODES`: `on` shows a promotion code box at checkout.
- `BILLING_PRICE_LABEL`: what to call the price on screen. Left out, it's
  read from the Stripe price, for example "$12.95 a month".

**Try it.** In test mode, open a business, go to **Settings, Billing** and
subscribe with the card number `4242 4242 4242 4242`, any future date and any
three digits. You should come back to "Subscribed". Then cancel from **Manage
billing** and see the page say when the business becomes read-only.

To change the price later, add a new price to the same product and put its ID
in `BILLING_STRIPE_PRICE_ID`. People already subscribed stay on the price
they have until you move them in Stripe.

### Your own books, and friends

A business you don't want to charge, such as your own, can be made free for
good on the operator page (Step 4): find it and choose **Make free**.

## Step 3: Say who runs it

People paying for a service are owed its terms and a privacy policy. two pans
has both written in plain language and fills in who you are:

| Setting | Value |
| --- | --- |
| `LEGAL_OPERATOR_NAME` | you or your company, as it should appear |
| `LEGAL_CONTACT_EMAIL` | where people can write to you |
| `LEGAL_GOVERNING_LAW` | optional, as it reads after "the laws of", for example `the State of Colorado` |
| `LEGAL_EFFECTIVE_DATE` | optional, for example `January 1, 2027` |

With the first two set, `/terms` and `/privacy` are published and linked from
the sign-in page. The privacy page lists the outside services your copy uses
(hosting, database, email, Stripe, a bank feed), worked out from your
settings, so it can't drift from what you've set up. If you use a service
two pans can't see, add it with `LEGAL_OTHER_SERVICES`, as `Name: what it
does`, separated by semicolons.

**These pages are a starting point, not legal advice.** Have a lawyer read
them before you charge anyone, especially if you have customers outside your
own country. The wording is in
[`src/app/terms`](../../src/app/terms/page.tsx) and
[`src/app/privacy`](../../src/app/privacy/page.tsx) if it needs changing.

two pans never gives tax advice, and says so on the sign-in page, the reports
and the terms. Keep it that way in anything you write about your service.

## Step 4: Name yourself the operator

Set `OPERATOR_EMAILS` to your sign-in email (several, separated by commas),
and open `https://<your address>/operator`. It shows:

- how many people and businesses there are, how many are in the trial,
  subscribed, behind on payment or read-only;
- each business with its owners, when it started, when it was last used,
  how much it holds and how it stands, with a search by name or email;
- what failed lately.

It never shows anything from anyone's books. Anyone not on the list gets "not
found".

## Step 5: Keep the database up to date on every deploy

A new version of two pans sometimes needs new places in the database. If the
code goes live before the database has them, screens fail. There are two ways
to make sure that never happens; use one.

- **Let the build do it.** If your copy was made with the Deploy button, it
  already does: the build brings the database up to date and stops the deploy
  if that fails.
- **Let GitHub do it.** If you set your copy up by hand and keep the database
  owner's connection out of the app's settings, add it to your GitHub
  repository instead: **Settings**, **Secrets and variables**, **Actions**,
  **New repository secret**, named `DATABASE_URL_OWNER`. The **Migrate
  database** workflow then updates the database whenever a new version
  arrives, and the build waits for it. If the database never catches up, the
  build fails and the version you had stays live.

Either way, `https://<your address>/api/health` answers `200` when the app
can reach its database and the database is up to date, and `503` when it
isn't. Point an uptime monitor at it.

## What each business may use

A few things cost you money each time they're used, so a copy with billing on
gives each business an allowance:

| What | Allowance | Setting |
| --- | --- | --- |
| Receipts read into text, each month | 300 | `LIMIT_RECEIPT_READS` |
| Invoices emailed, each month | 200 | `LIMIT_INVOICE_EMAILS` |
| Invoices emailed during the free trial | 25 | `LIMIT_TRIAL_INVOICE_EMAILS` |
| Receipts kept | 2 GB | `LIMIT_STORAGE_MB` |
| Connected feeds that hold a sign-in | 6 | `LIMIT_CONNECTIONS` |

Set any of them to another whole number, or to `none`. An owner sees what
their business has used under **Settings, Billing**. Someone who reaches an
allowance is told so in plain words and can carry on by hand: a receipt can
still be attached without being read, and an invoice's link can still be
copied and sent.

AI helpers aren't in this list because they don't cost you anything: each
business adds its own key and sets its own monthly cap under **Settings, AI**.

## When something fails

Failures a screen couldn't handle are kept for thirty days and listed on the
operator page, with the page they happened on and how often. They never
include what someone typed or anything from their books.

To be told as they happen, set `ERROR_REPORT_DSN` to the address your error
service gives you. Any service that accepts Sentry-style reports works.

## Before the first payment

- [ ] Sign-in emails arrive for an address that isn't yours.
- [ ] Billing was tried end to end in Stripe's test mode: subscribe, come
      back, cancel, and see the business go read-only when the paid time ends.
- [ ] The live Stripe key, price and webhook secret are set, and the webhook
      endpoint in live mode shows deliveries succeeding.
- [ ] `/terms` and `/privacy` are published and a lawyer has read them.
- [ ] `/api/health` is watched by an uptime monitor.
- [ ] Your database has backups you have restored at least once. On Neon,
      that means a paid plan: the free one keeps six hours.
- [ ] You know how you'll answer a customer who writes in, and the address
      in `LEGAL_CONTACT_EMAIL` reaches you.
- [ ] You've asked an accountant whether you need to collect sales tax or
      VAT on what you sell.
