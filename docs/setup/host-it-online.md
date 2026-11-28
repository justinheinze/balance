# Put balance online

This guide takes you from nothing to your own copy of balance on the
internet, at a web address you can open from any phone or computer, with
sign-in links sent by email. It uses the services balance was built and
tested on:

| Service | What it does for balance | Cost to start |
| --- | --- | --- |
| [GitHub](https://github.com) | Keeps your copy of balance's code | Free |
| [Neon](https://neon.tech) | The database where your books are kept | Free plan |
| [Vercel](https://vercel.com) | Runs balance on the web, runs the daily sync, and stores receipt photos (Vercel Blob) | Free plan to try it (see the note below) |
| [Resend](https://resend.com) | Sends the sign-in emails | Free plan |

You'll make your own account with each. Your copy and your books are yours
alone; nothing is shared with anyone else's copy.

Plan on one to two hours. No programming is needed, but you will copy and
paste a few commands and some long codes, so go slowly and check each one.

If you only want to try balance on one computer, without any accounts,
[Run balance on your own computer](run-on-your-computer.md) is simpler.

**About cost.** Every service above has a free plan that's plenty for trying
balance and for a small business's volume. Vercel's free **Hobby** plan is
meant for personal, non-commercial use, so if a business relies on your copy,
read Vercel's [plans](https://vercel.com/docs/plans) and expect to move to
their Pro plan. Check each service's pricing page for current limits.

- [What you need](#what-you-need)
- [Step 1: Open a terminal](#step-1-open-a-terminal)
- [Step 2: Install Git, Node.js and pnpm](#step-2-install-git-nodejs-and-pnpm)
- [Step 3: Download balance and make your secrets](#step-3-download-balance-and-make-your-secrets)
- [Step 4: Create the database (Neon)](#step-4-create-the-database-neon)
- [Step 5: Set up sign-in emails (Resend)](#step-5-set-up-sign-in-emails-resend)
- [Step 6: Make a GitHub account](#step-6-make-a-github-account)
- [Step 7: Deploy with the button](#step-7-deploy-with-the-button)
- [Step 8: Sign in](#step-8-sign-in)
- [Who can sign up](#who-can-sign-up)
- [Get a newer version](#get-a-newer-version)
- [Extras](#extras)
- [If something goes wrong](#if-something-goes-wrong)

## What you need

| | |
| --- | --- |
| **A computer** | Windows 10 or 11, or a Mac. You use it to set things up and to install updates; balance itself runs on Vercel, so this computer doesn't need to stay on. |
| **A web browser and an email address** | For signing up to each service. Signing up to Neon and Vercel with your GitHub account (Step 6) saves passwords. |
| **Programs to install** | Git, Node.js and pnpm, all free (Step 2). They're only used for setup and updates. |
| **A domain name (optional)** | To email sign-in links to anyone other than yourself, Resend needs a domain you own, such as `yoursalon.com`. Without one you can still sign in yourself. See Step 5. |
| **Admin rights** | To install programs on the computer. |

## Step 1: Open a terminal

A terminal is a window where you type commands instead of clicking. Each
command in this guide is in a grey box like this:

```
git --version
```

To run one: copy it, paste it into the terminal, and press **Enter**, then wait
for the prompt (the bit ending in `>` or `%`) to come back before the next.

**Windows:** click Start, type `PowerShell`, and open **Windows PowerShell**.
Paste with a right-click or **Ctrl+V**.

**Mac:** press **Command+Space**, type `Terminal`, and press Enter. Paste with
**Command+V**.

Red text or the word "error" usually means something needs attention; see
[If something goes wrong](#if-something-goes-wrong).

## Step 2: Install Git, Node.js and pnpm

**Git** downloads balance's code. **Node.js** runs balance's two setup tools.
**pnpm** installs the pieces those tools need.

1. **Git.**
   - Windows: go to [git-scm.com/downloads/win](https://git-scm.com/downloads/win),
     download the "64-bit Git for Windows Setup", open it, and click **Next**
     through every screen.
   - Mac: run `git --version` in Terminal. If a box offers to install
     "command line developer tools", click **Install** and wait.
2. **Node.js.** Go to [nodejs.org](https://nodejs.org), download the **LTS**
   version for your computer, open it and click through. On Windows, leave
   the box for "Tools for Native Modules" unchecked; it isn't needed.
3. **Close the terminal and open a new one**, so it finds the new programs.
4. **Windows only:** PowerShell blocks some installed tools from running until
   you allow it. Run this once and type `Y` if asked:

   ```
   Set-ExecutionPolicy -Scope CurrentUser RemoteSigned
   ```
5. **pnpm.**
   - Windows:

     ```
     npm install -g pnpm@10
     ```
   - Mac (it asks for your Mac password; nothing appears as you type it,
     which is normal):

     ```
     sudo npm install -g pnpm@10
     ```

**It worked when** each of these prints a version number (Node.js 22 or newer,
pnpm 10):

```
git --version
node --version
pnpm --version
```

## Step 3: Download balance and make your secrets

```
cd ~
git clone https://github.com/justinheinze/balance.git
cd balance
pnpm install
pnpm env:init
```

The first three lines download balance into a folder called `balance` in your
home folder. `pnpm install` fetches what the setup tools need (a minute or
two). `pnpm env:init` creates a settings file called `.env.local` and fills
in five secret codes for your copy.

**It worked when** the last command prints:

```
Wrote .env.local, filled in: AUTH_SECRET, CONNECTION_SECRETS_KEY, VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, CRON_SECRET
```

Open the file to see it. Windows: `notepad .env.local`. Mac: `open -e .env.local`.
Keep it open; you'll paste more into it and copy from it. Treat it like a
password: don't share it or post it anywhere. If you lose it, the secrets can
be regenerated, but `CONNECTION_SECRETS_KEY` unlocks saved connections, so
changing it later means reconnecting them.

Every command from now on is run in the `balance` folder. If you open a new
terminal, run `cd ~/balance` first.

## Step 4: Create the database (Neon)

1. Go to [neon.tech](https://neon.tech) and sign up (signing up with GitHub or
   Google is quickest).
2. Create a project. Name it `balance`. For the region pick **AWS US East (N.
   Virginia)** if you're in North America: Vercel runs in that area by
   default, so it's fastest. Any Postgres version 16 or newer is fine; keep
   the default.
3. On the project's dashboard, click **Connect**. A box shows a connection
   string, a long line starting with `postgresql://`. It holds the database
   address and a password.

You need **two** connection strings, and they go into `.env.local`:

**The owner connection, `DATABASE_URL_OWNER`.** In the **Connect** box, turn
**Connection pooling** off, copy the string, and paste it after
`DATABASE_URL_OWNER=` in `.env.local`, with no spaces or quotes. It looks like:

```
DATABASE_URL_OWNER=postgresql://neondb_owner:npg_AbC123xyz@ep-cool-name-a1b2c3d4.us-east-1.aws.neon.tech/neondb?sslmode=require&channel_binding=require
```

This one can do anything to the database. It stays on your computer and is
only used to set the database up.

**The app's connection, `DATABASE_URL`.** balance itself signs in to the
database as a separate, limited user called `ledger_app_login`, which can only
ever see one business's books at a time. You make its connection string by
editing a copy of Neon's:

1. Make up a password for it. Letters and numbers only. This makes a good one:

   ```
   node -e "console.log(require('crypto').randomBytes(16).toString('hex'))"
   ```
2. In the **Connect** box, turn **Connection pooling** on, and copy the string.
   (The address now has `-pooler` in it.)
3. Paste it after `DATABASE_URL=` in `.env.local`. Then replace the user name
   and password, which are the part between `postgresql://` and `@`, with
   `ledger_app_login:` and your new password. Before and after:

   ```
   postgresql://neondb_owner:npg_AbC123xyz@ep-cool-name-a1b2c3d4-pooler.us-east-1.aws.neon.tech/neondb?sslmode=require&channel_binding=require
   postgresql://ledger_app_login:5f0c9e2b7a1d4c3e8b6a9f0e1d2c3b4a@ep-cool-name-a1b2c3d4-pooler.us-east-1.aws.neon.tech/neondb?sslmode=require&channel_binding=require
   ```

Don't create `ledger_app_login` in Neon's own screens: users made there get
admin powers, and balance's user must not have them. The next command creates
it properly.

Save `.env.local`, then set up the database:

```
pnpm db:setup
```

**It worked when** it ends with:

```
Applying migrations…
  24 migrations applied.
Created app role ledger_app_login (member of ledger_app).
Checked: the app role can't bypass row-level security and owns no tables.
Checked: DATABASE_URL connects and can read the app's tables.
Database ready.
```

(The number of migrations grows as balance gets new features.) It's safe to
run again, and you'll run it again whenever you update balance.

## Step 5: Set up sign-in emails (Resend)

balance has no passwords. You type your email address and it sends a link
(and a short code) that signs you in.

1. Go to [resend.com](https://resend.com) and sign up.
2. Click **API Keys**, then **Create API Key**. Name it `balance`, choose
   **Sending access**, and create it. Copy the key (it starts with `re_`)
   right away: Resend only shows it once. Paste it after `AUTH_RESEND_KEY=` in
   `.env.local` to keep it with the rest.
3. Decide who the emails come from, the "sender":
   - **With a domain you own** (best): in Resend, click **Domains**, **Add
     Domain**, and type your domain. Resend lists a few DNS records. Add each
     one where you bought the domain (GoDaddy, Namecheap, Squarespace,
     Cloudflare and so on, usually under "DNS" or "Manage DNS"), then click
     **Verify** in Resend. It can take from minutes to a few hours. Your
     sender is then something like `balance <signin@yoursalon.com>`.
   - **Without a domain:** use `balance <onboarding@resend.dev>`. Resend only
     lets this sender email the address you signed up to Resend with, so it's
     fine if you're the only one signing in, and you can switch to a domain
     later.
4. Put the sender after `AUTH_EMAIL_FROM=` in `.env.local`, in double quotes,
   for example `AUTH_EMAIL_FROM="balance <onboarding@resend.dev>"`.

## Step 6: Make a GitHub account

The button in the next step copies balance into your own GitHub account, and
Vercel runs it from there. Go to [github.com/signup](https://github.com/signup)
and make an account (free). If you already have one, sign in.

## Step 7: Deploy with the button

Have `.env.local` open. Then click:

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2Fjustinheinze%2Fbalance&project-name=balance&repository-name=balance&env=DATABASE_URL%2CAUTH_SECRET%2CCONNECTION_SECRETS_KEY%2CCRON_SECRET%2CVAPID_PUBLIC_KEY%2CVAPID_PRIVATE_KEY%2CAUTH_RESEND_KEY%2CAUTH_EMAIL_FROM&envDescription=Your%20app%20database%20connection%20%28from%20Neon%29%2C%20the%20secrets%20pnpm%20env%3Ainit%20wrote%20into%20.env.local%2C%20and%20your%20Resend%20key%20and%20sender.&envLink=https%3A%2F%2Fgithub.com%2Fjustinheinze%2Fbalance%2Fblob%2Fmain%2Fdocs%2Fsetup%2Fhost-it-online.md%23step-7-deploy-with-the-button&stores=%5B%7B%22type%22%3A%22blob%22%2C%22access%22%3A%22private%22%7D%5D)

1. **Sign in to Vercel.** Choose **Continue with GitHub** and allow it. If
   you're new to Vercel, pick the **Hobby** plan and your name.
2. **Create the Git repository.** Vercel offers to make a repository named
   `balance` in your GitHub account. Keep the name. Ticking **Create private
   Git repository** is a good idea. Click **Create**. If GitHub asks to let
   Vercel see your repositories, allow it.
3. **Add storage.** Vercel offers to create a Blob store for receipt photos,
   set to private. Accept it, keep or change the name, and create it. That's
   the only storage balance needs from Vercel.
4. **Fill in the settings.** Vercel asks for eight values. Copy each from
   `.env.local`: everything after the `=` on the matching line, without
   quotes.

   | Vercel asks for | Copy from `.env.local` |
   | --- | --- |
   | `DATABASE_URL` | the `ledger_app_login` string from Step 4 (**not** `DATABASE_URL_OWNER`) |
   | `AUTH_SECRET` | `AUTH_SECRET` |
   | `CONNECTION_SECRETS_KEY` | `CONNECTION_SECRETS_KEY` |
   | `CRON_SECRET` | `CRON_SECRET` |
   | `VAPID_PUBLIC_KEY` | `VAPID_PUBLIC_KEY` |
   | `VAPID_PRIVATE_KEY` | `VAPID_PRIVATE_KEY` |
   | `AUTH_RESEND_KEY` | your Resend key from Step 5 |
   | `AUTH_EMAIL_FROM` | your sender, such as `balance <onboarding@resend.dev>` |

   Never give Vercel `DATABASE_URL_OWNER`. The running app should only ever
   hold the limited connection.
5. Click **Deploy** and wait 2 to 5 minutes while it builds.

**It worked when** Vercel shows a "Congratulations" page with a preview of the
sign-in page. Click **Continue to Dashboard**. Your site's address is shown
under **Domains**, something like `balance-abc123.vercel.app`.

## Step 8: Sign in

1. Open your site's address. You'll see balance's sign-in page.
2. Type your email address (the Resend sign-up address if you're using the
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

When balance gets new features, bring them into your copy like this. Do the
database step before the code reaches Vercel, since new code can rely on new
parts of the database.

**The first time only**, connect the `balance` folder on your computer to
your own GitHub copy. On your repository's page on GitHub, click the green
**Code** button and copy the HTTPS address, then:

```
cd ~/balance
git remote add mine https://github.com/<your GitHub name>/balance.git
```

**Each update:**

```
cd ~/balance
git pull
pnpm install
pnpm db:setup
git push --force mine main
```

`git pull` downloads the new version, `pnpm db:setup` brings your database up
to date (it reads the same `.env.local`), and the last line copies the new
version into your GitHub copy, which tells Vercel to rebuild your site (a few
minutes). `--force` is needed because your GitHub copy started as a separate
snapshot; it replaces what's there, which is fine as long as you don't edit
code in your GitHub copy yourself.

The first push opens a sign-in window. On Windows, choose **Sign in with your
browser**. On a Mac, Git asks for your GitHub user name and a password: use a
[personal access token](https://github.com/settings/tokens) (classic, with the
**repo** box ticked) as the password.

Watch the rebuild under your project's **Deployments** in Vercel; it's done
when the newest one says **Ready**.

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
| `APP_URL` | Your site's full address, such as `https://books.yoursalon.com`. Set it if you add your own domain, before connecting Square or Plaid. |

**Your own web address.** In Vercel, **Settings**, **Domains**, add a domain
or subdomain you own and follow the DNS instructions. Then set `APP_URL` to it.

**Card payments and bank feeds (Square, Plaid), and AI helpers** are optional
and need keys of your own; see
[Your first steps in balance](first-steps.md#optional-extras). They have not
yet been tried with real keys.

**Previews.** Vercel builds a preview for any branch other than `main`, using
the same database. If you start changing the code on branches, give previews
their own database first: in Neon make a branch called `preview`, make its
`ledger_app_login` connection string the same way as in Step 4, and in Vercel
set a second `DATABASE_URL` for the **Preview** environment only. Run
`pnpm db:setup` against the preview branch too when you update. If you never
make branches, you can ignore this.

**Backups.** Neon keeps a short history of your database that you can restore
from (see Neon's **Backup & Restore** page for your plan). The year-end
package (under **Export**) is a good yearly copy of your books and receipts to keep
yourself.

## If something goes wrong

- **"running scripts is disabled on this system" (Windows):** do Step 2, item 4.
- **"command not found" or "is not recognized" for `git`, `node` or `pnpm`:**
  close the terminal, open a new one, and try again. If it still fails, the
  install didn't finish; run that installer again.
- **"EACCES: permission denied" installing pnpm on a Mac:** you left out
  `sudo`. Run the Mac command in Step 2 exactly.
- **`pnpm db:setup` says "Set DATABASE_URL_OWNER ... first":** `.env.local`
  wasn't saved, or the lines are empty. Save it and check there's no space
  after the `=`.
- **`pnpm db:setup` says "password authentication failed":** the owner string
  was copied incompletely. Copy it again from Neon's **Connect** box.
- **`pnpm db:setup` says the app role "can bypass row-level security":** a
  user with that name was created in Neon's screens. Use a different name in
  `DATABASE_URL`, such as `balance_app`, and run it again (use the same name in
  Vercel).
- **The site shows an error right after deploying:** check that `DATABASE_URL`
  in Vercel is the `ledger_app_login` one and that `pnpm db:setup` finished.
  Vercel's **Logs** tab shows the actual error.
- **No sign-in email arrives:** check spam. With the `onboarding@resend.dev`
  sender, it only goes to your Resend sign-up address. Resend's **Emails**
  page shows whether it was sent. If you're not the first account and signup
  is invite-only, nothing is sent until an owner adds you.
- **Receipts won't attach:** the Blob store isn't connected. In Vercel, open
  **Storage**, create a **Blob** store with **private** access, connect it to
  your project, and redeploy.
