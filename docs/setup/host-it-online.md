# Put balance online

This guide takes you from nothing to your own copy of balance on the
internet, at a web address you can open from any phone or computer, with
sign-in links sent by email. **You make three free accounts, press one
button, and paste one key.** There's nothing to install and no other settings
to fill in.

The button sets up everything balance runs on, each in your own name:

| Service | What it does for balance | Cost to start |
| --- | --- | --- |
| [GitHub](https://github.com) | Keeps your copy of balance's code | Free |
| [Vercel](https://vercel.com) | Runs balance on the web, sets up and updates the database, runs the daily sync, and stores receipt photos | Free plan to try it (see the note below) |
| [Neon](https://neon.tech), added through Vercel | The database where your books are kept | Free plan |
| [Resend](https://resend.com) | Sends the sign-in emails (no domain needed to start) | Free plan |

Your copy and your books are yours alone; nothing is shared with anyone
else's copy. Plan on 15 to 30 minutes.

If you only want to try balance on one computer, without any accounts,
[Run balance on your own computer](run-on-your-computer.md) is the other way.

**About cost.** Every service above has a free plan that's plenty for trying
balance and for a small business's volume (Resend's free plan, for example,
sends 100 emails a day). Vercel's free **Hobby** plan is meant for personal,
non-commercial use, so if a business relies on your copy, read Vercel's
[plans](https://vercel.com/docs/plans) and expect to move to their Pro plan.
Check each service's pricing page for current limits.

- [What you need](#what-you-need)
- [Step 1: Make a GitHub account](#step-1-make-a-github-account)
- [Step 2: Make a Resend account and copy its key](#step-2-make-a-resend-account-and-copy-its-key)
- [Step 3: Press the button](#step-3-press-the-button)
- [Step 4: Sign in](#step-4-sign-in)
- [Who can sign up](#who-can-sign-up)
- [Send sign-in emails to other people](#send-sign-in-emails-to-other-people)
- [Sign in with a passkey](#sign-in-with-a-passkey)
- [Sign in with Google (optional)](#sign-in-with-google-optional)
- [Get a newer version](#get-a-newer-version)
- [Extras](#extras)
- [Keep this safe](#keep-this-safe)
- [If something goes wrong](#if-something-goes-wrong)

## What you need

| | |
| --- | --- |
| **A computer or tablet with a web browser** | Any recent Chrome, Edge, Safari or Firefox. Nothing gets installed, and your computer doesn't need to stay on afterwards. |
| **An email address** | For your accounts, and for signing in to balance. Use the same one throughout: at first, balance can only email the address on your Resend account. |
| **A domain name (optional, later)** | To email sign-in links to other people, such as staff, you'll need a domain you own, such as `yoursalon.com`. See [Send sign-in emails to other people](#send-sign-in-emails-to-other-people). |

## Step 1: Make a GitHub account

The button copies balance into your own GitHub account, and Vercel runs it
from there. Go to [github.com/signup](https://github.com/signup) and make an
account (free). If you already have one, sign in.

## Step 2: Make a Resend account and copy its key

Resend sends balance's sign-in emails. You don't need a domain for this.

1. Go to [resend.com/signup](https://resend.com/signup) and sign up with
   **the email address you'll sign in to balance with**. Resend's free plan
   is fine. If it asks you to add a domain, skip it.
2. Open [resend.com/api-keys](https://resend.com/api-keys), click **Create
   API Key**, name it `balance`, keep **Full access**, and click **Add**.
3. Copy the key (it starts with `re_`). Resend shows it only once, so keep
   the tab open until Step 3 is done. If you lose it, delete it and make a
   new one.

**It worked when** you have a key starting with `re_` copied.

## Step 3: Press the button

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2Fjustinheinze%2Fbalance&project-name=balance&repository-name=balance&env=RESEND_API_KEY&envDescription=Your%20Resend%20API%20key%2C%20for%20sign-in%20emails.%20The%20free%20plan%20with%20no%20domain%20is%20fine.&envLink=https%3A%2F%2Fresend.com%2Fapi-keys&stores=%5B%7B%22type%22%3A%22integration%22%2C%22integrationSlug%22%3A%22neon%22%2C%22productSlug%22%3A%22neon%22%2C%22protocol%22%3A%22storage%22%7D%2C%7B%22type%22%3A%22blob%22%2C%22access%22%3A%22private%22%7D%5D)

Then follow Vercel's screens:

1. **Sign in to Vercel.** Choose **Continue with GitHub** and allow it. If
   you're new to Vercel, pick the **Hobby** plan and your name. This makes
   your Vercel account.
2. **Create the Git repository.** Vercel offers to make a repository named
   `balance` in your GitHub account. Keep the name. Ticking **Create private
   Git repository** is a good idea. Click **Create**. If GitHub asks to let
   Vercel see your repositories, allow it.
3. **Add the two services** Vercel lists, one at a time, accepting the
   suggested names and the free plans:
   - **Neon** (the database): pick the region closest to you (for North
     America, **US East**), and accept Neon's terms.
   - **Blob** (receipt photos): it's already set to private. Create it.
4. **Paste your Resend key** into the box named `RESEND_API_KEY`.
5. Click **Deploy** and wait 3 to 6 minutes. While it builds, it also sets up
   your database: the build log shows "Setting up the database" and then
   "Database ready."

**It worked when** Vercel shows a "Congratulations" page with a preview of the
sign-in page. Click **Continue to Dashboard**. Your site's address is shown
under **Domains**, something like `balance-abc123.vercel.app`.

If it stops before building with "One or more integration resources failed to
provision", one of the services was still being set up. Wait a minute or two,
refresh the page, and click **Redeploy**.

## Step 4: Sign in

1. Open your site's address. You'll see balance's sign-in page.
2. Type **the email address on your Resend account** and click **Email me a
   sign-in link**.
3. Open the email "Sign in to balance" and click the link, or type its short
   code on the sign-in page. Check your spam folder if it isn't there within a
   minute.

**It worked when** you see **Let's set up your books**. Do this before you
share the address: the first account on a new copy is always let in, and it
becomes the owner. Then carry on with
[Your first steps in balance](first-steps.md).

Bookmark the address, and on your phone add it to your home screen (see
[Install it as an app](first-steps.md#install-it-as-an-app)). Then add a
passkey, so next time you sign in with Face ID or Touch ID instead of waiting
for an email: see [Sign in with a passkey](#sign-in-with-a-passkey).

## Who can sign up

Signing in by email (or with Google) also creates an account. By default your copy is
**invite-only**: only the first account (you), people an owner adds under
**Settings, Members**, and addresses you list in `SIGNUP_ALLOWED_EMAILS` (for
example `@yoursalon.com` for everyone at a domain) get in. Anyone else who
asks for a link sees the usual "a link is on its way" page, but no email is
sent. Someone who isn't invited and tries **Continue with Google** is told
their Google account doesn't have access. The check is on the email address,
so it's the same whichever way someone signs in.

To let any business sign up and set up its own books on your copy, set
`SIGNUP` to `open` (see [Extras](#extras) for how to change a setting) and
share `https://<your address>/signup`.

Either way, each address can ask for 5 links an hour and each network 30, so
nobody can run up your email bill.

## Send sign-in emails to other people

At first, emails come from Resend's test sender, which only delivers to your
own address (the one on your Resend account). That's enough to
use balance yourself. To add staff or a bookkeeper, who'll each sign in with
their own email, give balance a sender on a domain you own:

1. Sign in to [resend.com](https://resend.com).
2. In Resend, **Domains**, **Add Domain**, and type your domain. Resend lists
   a few DNS records. Add each one where you bought the domain (GoDaddy,
   Namecheap, Squarespace, Cloudflare and so on, usually under "DNS" or
   "Manage DNS"), then click **Verify**. It can take from minutes to a few
   hours.
3. In Vercel, add the setting `AUTH_EMAIL_FROM` with a sender on that domain,
   such as `balance <signin@yoursalon.com>` (see [Extras](#extras) for how),
   and redeploy.

## Sign in with a passkey

A passkey lets you sign in with Face ID, Touch ID, Windows Hello or your
phone's screen lock: nothing to type and no email to wait for. It's the most
secure way in, because it only works on your own site and can't be phished or
guessed. Passkeys are built in and free; there's nothing to set up.

1. Sign in once the usual way.
2. Open **Settings**, **Sign-in and passkeys**, and click **Add a passkey**.
   Your phone or computer asks for your face, fingerprint or screen lock.
3. Next time, click **Sign in with a passkey** on the sign-in page.

With iCloud Keychain, Google Password Manager or a password manager such as
1Password, a passkey made on one device works on your others too. Each person
adds their own. Email (or Google) stays as the way back in if a device is
lost.

## Sign in with Google (optional)

You can add a **Continue with Google** button, for you and anyone with a
Google or Gmail address. It's free. It takes about 10 minutes in Google's
console, and you'll copy two values into Vercel. You can keep email links as
well, or use Google instead of Resend: with Google set up and no Resend key,
the sign-in page shows Google and passkeys only.

**Make the Google sign-in client:**

1. Go to [console.cloud.google.com](https://console.cloud.google.com) and sign
   in with your Google account. Accept the terms if asked.
2. At the top left, click the project picker, then **New project**. Name it
   `balance` and click **Create**. Make sure it's selected at the top.
3. Open [Google Auth Platform](https://console.cloud.google.com/auth/overview)
   and click **Get started**.
   - **App name:** `balance` (or your business's name). **User support
     email:** your address. Click **Next**.
   - **Audience:** choose **External**. Click **Next**.
   - **Contact information:** your address. Click **Next**, tick the
     agreement, and click **Create**.
4. Click **Audience** on the left, then **Publish app** and **Confirm**, so
   staff can sign in too, not only you. balance only asks Google for a
   person's name and email address, so Google doesn't need to review it.
5. Click **Clients** on the left, then **Create client**.
   - **Application type:** Web application. **Name:** `balance`.
   - Under **Authorized redirect URIs**, click **Add URI** and paste your
     site's address followed by `/api/auth/callback/google`, for example
     `https://balance-yourname.vercel.app/api/auth/callback/google`. If you
     use your own domain, add one for that address too.
   - Click **Create**.
6. A box shows the **Client ID** and **Client secret**. Copy both now: Google
   won't show the secret again (you can make a new one later if you lose it).

**Add them to Vercel** (see [Extras](#extras) for where settings live):

| Setting | Value |
| --- | --- |
| `AUTH_GOOGLE_ID` | The Client ID (ends in `.apps.googleusercontent.com`) |
| `AUTH_GOOGLE_SECRET` | The Client secret |

Redeploy. The sign-in page now has **Continue with Google**. Invite-only
still applies: add staff under **Settings, Members** with the Google address
they'll use.

**If Google says "redirect_uri_mismatch":** the address in step 5 doesn't
match your site exactly. Check `https`, the spelling, and that there's no
extra `/` at the end, then try again a few minutes after saving.

## Get a newer version

When balance gets new features, you can bring them into your copy from
GitHub, in the browser:

1. Go to your `balance` repository on GitHub (github.com, your picture at the
   top right, **Your repositories**, `balance`).
2. Click the **Actions** tab. If GitHub asks, click to enable workflows.
3. In the list on the left, click **Get the latest balance**, then **Run
   workflow**, and **Run workflow** again in the box that opens.
4. Wait a minute for it to show a green tick. It copies the newest version of
   balance into your repository, and Vercel starts deploying it straight away.
5. In Vercel, open your project's **Deployments**. The newest one sets up any
   new parts of the database and then goes live; it's done when it says
   **Ready**.

If the database step fails, that deployment fails and your site keeps running
the previous version, untouched. The build log says what went wrong.

The update replaces balance's files in your repository with the new version.
That's what you want unless you've changed the code yourself; your books and
settings live in Neon and Vercel and aren't affected.

## Extras

**Changing a setting** on your live copy: in Vercel, open your project,
**Settings**, **Environment Variables**. Add or edit the variable, save, then
go to **Deployments**, click the **⋯** next to the newest one, and choose
**Redeploy** so it takes effect.

| Setting | What it does |
| --- | --- |
| `DEMO_MODE` = `on` | Offers a year of made-up sample books at the end of setup. Remove it before real use. |
| `SIGNUP` = `open` | Anyone can create an account. Leave it out for invite-only. |
| `SIGNUP_ALLOWED_EMAILS` | More people allowed in while invite-only, comma-separated: `ana@example.com, @yoursalon.com`. |
| `AUTH_EMAIL_FROM` | Change the sender, for example once your domain is verified in Resend. |
| `AUTH_GOOGLE_ID` and `AUTH_GOOGLE_SECRET` | Adds **Continue with Google**. See [Sign in with Google](#sign-in-with-google-optional). |
| `APP_URL` | Your site's full address, such as `https://books.yoursalon.com`. Set it if you add your own domain, before connecting Square or Plaid. |

**Your own web address.** In Vercel, **Settings**, **Domains**, add a domain
or subdomain you own and follow the DNS instructions. Then set `APP_URL` to it.

**Card payments and bank feeds (Square, Plaid), and AI helpers** are optional
and need keys of your own; see
[Your first steps in balance](first-steps.md#optional-extras). They have not
yet been tried with real keys.

**Previews.** Vercel builds a "preview" for any branch other than `main`. Only
production deploys set up the database, but previews connect to the same
database, your real books. If you never make branches, you can ignore this.
If you start changing the code on branches, give previews their own database
first: make a `preview` branch in Neon, and in Vercel set `DATABASE_URL_OWNER`
for the **Preview** environment only to that branch's connection string (from
Neon's **Connect** box), plus `DB_SETUP_ON_PREVIEW` = `on`, also for
**Preview** only, so preview deploys set that branch up.

**Backups.** Neon keeps a short history of your database that you can restore
from (see Neon's **Backup & Restore** page for your plan). The year-end
package (under **Export**) is a good yearly copy of your books and receipts to
keep yourself.

## Keep this safe

balance works out its own secret keys from the database password that Neon
made, so you never have to make or store any. That has one consequence:
**don't reset or rotate the Neon database password** (Neon's "Rotate
Secrets" or "Reset password") unless you have to.

If you do, redeploy afterwards. Your books are unaffected, but everyone is
signed out, notifications need turning on again, and saved Square, Plaid and
AI key connections need entering again. To avoid that, before resetting, ask
whoever helps you with your copy to copy the current keys (`AUTH_SECRET`,
`CONNECTION_SECRETS_KEY`, `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`) into
Vercel's settings: values set there always win.

Vercel may show a yellow "Needs Attention" badge on the Neon settings in your
project. Nothing is broken: it marks any password-like value that project
members can read. balance never runs as that database user; it makes its own
limited login from it.

## If something goes wrong

- **"One or more integration resources failed to provision":** a service was
  still being set up. Wait a minute or two, refresh, and click **Redeploy**.
- **The deployment fails at "Setting up the database":** the build log (click
  the failed deployment) says why. "Couldn't connect to the database" usually
  means Neon isn't connected to the project: open **Storage** in Vercel and
  check Neon is listed and connected to Production, then redeploy. Your site
  keeps running the previous version until a deploy succeeds.
- **It says the app role "can bypass row-level security":** a login named
  `ledger_app_login` was made by hand in Neon. Delete it in Neon (**Roles**)
  and redeploy, and balance creates it properly.
- **The site shows an error after deploying:** open your project's **Logs**
  tab in Vercel for the actual error.
- **No sign-in email arrives:** check spam. Until you
  [add a domain](#send-sign-in-emails-to-other-people), emails only reach the
  address on your Resend account. Resend's
  **Emails** page shows whether one was sent. If you're not the first account
  and signup is invite-only, nothing is sent until an owner adds you.
- **Receipts won't attach:** the Blob store isn't connected. In Vercel, open
  **Storage**, create a **Blob** store with **private** access, connect it to
  your project, and redeploy.
- **"Get the latest balance" fails:** open the failed run for its message. If
  it says workflows are disabled, enable them on the Actions tab and run it
  again.

## Setting it up by hand instead

If you'd rather create Neon yourself, or use another database
host: set `DATABASE_URL_OWNER` to the database owner's connection string,
plus `AUTH_RESEND_KEY` and `AUTH_EMAIL_FROM`, and balance works out the rest
the same way. Setting `CRON_SECRET` to a long random value closes the daily
sync to everyone but Vercel's own call (without it, the sync is open but runs
at most once an hour and only does work that's due). You can also set every
secret and run the database setup yourself, as balance's developers do: see
[Work on the code](../../README.md#work-on-the-code) and
[.env.example](../../.env.example). Values you set always win over the ones
balance works out, and `pnpm db:setup` can be run by hand at any time.
