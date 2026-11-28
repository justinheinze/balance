# Put balance online

This guide takes you from nothing to your own copy of balance on the
internet, at a web address you can open from any phone or computer, with
sign-in links sent by email. **Everything happens in your web browser.**
There's nothing to install and no commands to type.

It uses the services balance was built and tested on:

| Service | What it does for balance | Cost to start |
| --- | --- | --- |
| [Neon](https://neon.tech) | The database where your books are kept | Free plan |
| [Resend](https://resend.com) | Sends the sign-in emails | Free plan |
| [GitHub](https://github.com) | Keeps your copy of balance's code | Free |
| [Vercel](https://vercel.com) | Runs balance on the web, sets up and updates the database, runs the daily sync, and stores receipt photos | Free plan to try it (see the note below) |

You'll make your own account with each. Your copy and your books are yours
alone; nothing is shared with anyone else's copy. Plan on 30 to 60 minutes.

If you only want to try balance on one computer, without any accounts,
[Run balance on your own computer](run-on-your-computer.md) is the other way.

**About cost.** Every service above has a free plan that's plenty for trying
balance and for a small business's volume. Vercel's free **Hobby** plan is
meant for personal, non-commercial use, so if a business relies on your copy,
read Vercel's [plans](https://vercel.com/docs/plans) and expect to move to
their Pro plan. Check each service's pricing page for current limits.

- [What you need](#what-you-need)
- [Step 1: Create the database (Neon)](#step-1-create-the-database-neon)
- [Step 2: Set up sign-in emails (Resend)](#step-2-set-up-sign-in-emails-resend)
- [Step 3: Make a GitHub account](#step-3-make-a-github-account)
- [Step 4: Deploy with the button](#step-4-deploy-with-the-button)
- [Step 5: Sign in](#step-5-sign-in)
- [Who can sign up](#who-can-sign-up)
- [Get a newer version](#get-a-newer-version)
- [Extras](#extras)
- [Keep these safe](#keep-these-safe)
- [If something goes wrong](#if-something-goes-wrong)

## What you need

| | |
| --- | --- |
| **A computer or tablet with a web browser** | Any recent Chrome, Edge, Safari or Firefox. Nothing gets installed. balance runs on Vercel, so your computer doesn't need to stay on afterwards. |
| **An email address** | For signing up to each service, and for signing in to balance. |
| **Somewhere to keep notes** | You'll copy a few long codes from one site to another. A note on your computer, or your password manager, is ideal. Keep it private. |
| **A domain name (optional)** | To email sign-in links to anyone other than yourself, Resend needs a domain you own, such as `yoursalon.com`. Without one you can still sign in yourself. See Step 2. |

## Step 1: Create the database (Neon)

1. Go to [neon.tech](https://neon.tech) and sign up. Signing up with GitHub or
   Google is quickest.
2. Create a project. Name it `balance`. For the region, pick **AWS US East (N.
   Virginia)** if you're in North America: Vercel runs in that area by
   default, so it's fastest. Keep the default Postgres version (16 or newer).
3. On the project's dashboard, click **Connect**. A box shows a **connection
   string**: a long line starting with `postgresql://`. Click **Copy** (or
   **Show password** first, if the password is hidden as `****`), and paste it
   into your notes. It looks like:

   ```
   postgresql://neondb_owner:npg_AbC123xyz@ep-cool-name-a1b2c3d4-pooler.us-east-1.aws.neon.tech/neondb?sslmode=require&channel_binding=require
   ```

That one line is all balance needs from Neon. It's the key to the whole
database, so treat it like a password. balance uses it to set up its tables
each time it's deployed, and to work out a separate, limited login for
everyday use that can only ever see one business's books at a time.

## Step 2: Set up sign-in emails (Resend)

balance has no passwords. You type your email address and it sends a link
(and a short code) that signs you in.

1. Go to [resend.com](https://resend.com) and sign up.
2. Click **API Keys**, then **Create API Key**. Name it `balance`, choose
   **Sending access**, and create it. Copy the key (it starts with `re_`)
   into your notes right away: Resend only shows it once.
3. Decide who the emails come from, the "sender":
   - **Without a domain** (quickest): use `balance <onboarding@resend.dev>`.
     Resend only lets this sender email the address you signed up to Resend
     with, so it's fine if you're the only one signing in for now. You can
     switch later.
   - **With a domain you own**: in Resend, click **Domains**, **Add Domain**,
     and type your domain. Resend lists a few DNS records. Add each one where
     you bought the domain (GoDaddy, Namecheap, Squarespace, Cloudflare and so
     on, usually under "DNS" or "Manage DNS"), then click **Verify** in
     Resend. It can take from minutes to a few hours. Your sender is then
     something like `balance <signin@yoursalon.com>`.

   Put the sender in your notes too.

## Step 3: Make a GitHub account

The button in the next step copies balance into your own GitHub account, and
Vercel runs it from there. Go to [github.com/signup](https://github.com/signup)
and make an account (free). If you already have one, sign in.

## Step 4: Deploy with the button

Have your notes open. Then click:

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2Fjustinheinze%2Fbalance&project-name=balance&repository-name=balance&env=DATABASE_URL_OWNER%2CCRON_SECRET%2CAUTH_RESEND_KEY%2CAUTH_EMAIL_FROM&envDescription=Your%20Neon%20connection%20string%2C%20a%20long%20password%20you%20make%20up%2C%20and%20your%20Resend%20key%20and%20sender.&envLink=https%3A%2F%2Fgithub.com%2Fjustinheinze%2Fbalance%2Fblob%2Fmain%2Fdocs%2Fsetup%2Fhost-it-online.md%23step-4-deploy-with-the-button&stores=%5B%7B%22type%22%3A%22blob%22%2C%22access%22%3A%22private%22%7D%5D)

1. **Sign in to Vercel.** Choose **Continue with GitHub** and allow it. If
   you're new to Vercel, pick the **Hobby** plan and your name.
2. **Create the Git repository.** Vercel offers to make a repository named
   `balance` in your GitHub account. Keep the name. Ticking **Create private
   Git repository** is a good idea. Click **Create**. If GitHub asks to let
   Vercel see your repositories, allow it.
3. **Add storage.** Vercel offers to create a Blob store for receipt photos,
   set to private. Accept it, keep or change the name, and create it.
4. **Fill in the four settings.** Paste each value exactly, with no spaces or
   quotes around it:

   | Vercel asks for | What to paste |
   | --- | --- |
   | `DATABASE_URL_OWNER` | the Neon connection string from Step 1 |
   | `CRON_SECRET` | a long password you make up, 20 characters or more, with no spaces. A browser's or password manager's suggested strong password is perfect. You won't need it again. |
   | `AUTH_RESEND_KEY` | the Resend key from Step 2 (starts with `re_`) |
   | `AUTH_EMAIL_FROM` | your sender from Step 2, such as `balance <onboarding@resend.dev>` |

5. Click **Deploy** and wait 3 to 6 minutes. While it builds, it also sets up
   your database: the build log shows "Setting up the database" and then
   "Database ready."

**It worked when** Vercel shows a "Congratulations" page with a preview of the
sign-in page. Click **Continue to Dashboard**. Your site's address is shown
under **Domains**, something like `balance-abc123.vercel.app`.

## Step 5: Sign in

1. Open your site's address. You'll see balance's sign-in page.
2. Type your email address (your Resend sign-up address, if you're using the
   `onboarding@resend.dev` sender) and click **Email me a sign-in link**.
3. Open the email "Sign in to balance" and click the link, or type its short
   code on the sign-in page. Check your spam folder if it isn't there within a
   minute.

**It worked when** you see **Let's set up your books**. Do this before you
share the address: the first account on a new copy is always let in, and it
becomes the owner. Then carry on with
[Your first steps in balance](first-steps.md).

Bookmark the address, and on your phone add it to your home screen (see
[Install it as an app](first-steps.md#install-it-as-an-app)).

## Who can sign up

Signing in by email also creates an account. By default your copy is
**invite-only**: only the first account (you), people an owner adds under
**Settings, Members**, and addresses you list in `SIGNUP_ALLOWED_EMAILS` (for
example `@yoursalon.com` for everyone at a domain) get in. Anyone else who
asks for a link sees the usual "a link is on its way" page, but no email is
sent.

To let any business sign up and set up its own books on your copy, set
`SIGNUP` to `open` (see [Extras](#extras) for how to change a setting) and
share `https://<your address>/signup`.

Either way, each address can ask for 5 links an hour and each network 30, so
nobody can run up your email bill.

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
| `APP_URL` | Your site's full address, such as `https://books.yoursalon.com`. Set it if you add your own domain, before connecting Square or Plaid. |

**Your own web address.** In Vercel, **Settings**, **Domains**, add a domain
or subdomain you own and follow the DNS instructions. Then set `APP_URL` to it.

**Card payments and bank feeds (Square, Plaid), and AI helpers** are optional
and need keys of your own; see
[Your first steps in balance](first-steps.md#optional-extras). They have not
yet been tried with real keys.

**Previews.** Vercel builds a "preview" for any branch other than `main`. Only
production deploys set up the database. Previews use the same settings,
including your real database, so if you start changing the code on branches,
give previews their own database first: in Neon, make a branch called
`preview`; in Vercel, add a second `DATABASE_URL_OWNER` for the **Preview**
environment only, with that branch's connection string; and add
`DB_SETUP_ON_PREVIEW` = `on`, also for **Preview** only, so preview deploys
set up that branch. If you never make branches, you can ignore this.

**Backups.** Neon keeps a short history of your database that you can restore
from (see Neon's **Backup & Restore** page for your plan). The year-end
package (under **Export**) is a good yearly copy of your books and receipts to
keep yourself.

## Keep these safe

balance works out its own secret keys from the Neon connection string, so you
don't have to make or store them. That has one consequence: **don't reset the
Neon owner password** unless you have to.

If you do reset it, put the new connection string in `DATABASE_URL_OWNER` in
Vercel and redeploy. Your books are unaffected, but everyone is signed out,
notifications need turning on again, and saved Square, Plaid and AI key
connections need entering again. To avoid that, before resetting, ask
whoever helps you with your copy to copy the current keys (`AUTH_SECRET`,
`CONNECTION_SECRETS_KEY`, `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`) into
Vercel's settings: values set there always win.

## If something goes wrong

- **The deployment fails at "Setting up the database":** the build log (click
  the failed deployment) says why. "Couldn't connect to the database" usually
  means the connection string was cut short or still has `****` for the
  password: copy it again from Neon's **Connect** box, update
  `DATABASE_URL_OWNER` in Vercel's settings, and redeploy.
- **It says the app role "can bypass row-level security":** a login named
  `ledger_app_login` was made by hand in Neon. Delete it in Neon (**Roles**)
  and redeploy, and balance creates it properly.
- **The site shows an error after deploying:** open your project's **Logs**
  tab in Vercel for the actual error.
- **No sign-in email arrives:** check spam. With the `onboarding@resend.dev`
  sender, it only goes to your Resend sign-up address. Resend's **Emails**
  page shows whether it was sent. If you're not the first account and signup
  is invite-only, nothing is sent until an owner adds you.
- **The daily sync doesn't run:** check `CRON_SECRET` is set in Vercel's
  settings; Vercel uses it to call balance once a day.
- **Receipts won't attach:** the Blob store isn't connected. In Vercel, open
  **Storage**, create a **Blob** store with **private** access, connect it to
  your project, and redeploy.
- **"Get the latest balance" fails:** open the failed run for its message. If
  it says workflows are disabled, enable them on the Actions tab and run it
  again.

## Setting it up from a terminal instead

If you're comfortable with a terminal, you can still set the secrets and the
database up yourself, as balance's developers do: see
[Work on the code](../../README.md#work-on-the-code) and
[.env.example](../../.env.example). Values you set always win over the ones
balance works out, and `pnpm db:setup` can be run by hand at any time.
