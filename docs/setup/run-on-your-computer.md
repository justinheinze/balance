# Run two pans on your own computer

This guide takes you from a computer with nothing installed to two pans open in
your web browser, running only on your computer. You don't need a website,
a hosting account or any programming knowledge. Plan on about an hour the
first time, most of it waiting for downloads.

If you'd rather have two pans on the internet, so you can open it on your
phone anywhere and other people can sign in, use
[Put two pans online](host-it-online.md) instead.

- [What you need](#what-you-need)
- [What you give up by running it at home](#what-you-give-up-by-running-it-at-home)
- [Step 1: Open a terminal](#step-1-open-a-terminal)
- [Step 2: Install Docker Desktop](#step-2-install-docker-desktop)
- [Step 3: Install Git](#step-3-install-git)
- [Step 4: Download two pans](#step-4-download-two-pans)
- [Step 5: Choose your settings (optional)](#step-5-choose-your-settings-optional)
- [Step 6: Start two pans](#step-6-start-two-pans)
- [Step 7: Sign in](#step-7-sign-in)
- [Everyday use](#everyday-use)
- [Back up your books](#back-up-your-books)
- [Get a newer version](#get-a-newer-version)
- [Extras](#extras)
- [If something goes wrong](#if-something-goes-wrong)

## What you need

| | |
| --- | --- |
| **A computer** | Windows 10 or 11 (64-bit), or a Mac from about 2018 or later on a recent macOS. 8 GB of memory is comfortable; about 10 GB of free disk space. |
| **Internet** | For setting up and for getting updates. Day to day, two pans works without it (see below). |
| **Programs to install** | Docker Desktop, which runs two pans, and Git, which downloads it. Both are free. Steps 2 and 3 walk you through them. |
| **Accounts** | None. Docker Desktop offers to make a Docker account; you can skip it. |
| **Admin rights** | You'll need to be allowed to install programs on the computer (you'll be asked for your computer password once or twice). |
| **Cost** | Free. Docker Desktop is free for personal use and for small businesses (fewer than 250 people and under $10 million a year). |

## What you give up by running it at home

Everything you type into two pans yourself works: payments, expenses, receipts,
importing files from your bank and from Microsoft Money or Quicken, reports,
sales tax, gift cards, packages, the year-end package for your tax preparer,
and the sample data mode. The limits are all about two pans living on one
computer rather than on the internet:

- **It's only on while your computer is.** two pans runs inside Docker Desktop.
  If the computer is off or asleep, or Docker Desktop isn't running, two pans
  isn't either. Your books are safe, they just can't be opened until it's back.
- **It's really only for this computer.** You open it at `http://localhost:3000`,
  which means "this computer". A phone or another computer on the same Wi-Fi
  can reach it at this computer's network address, but browsers won't let
  them install it as an app or save entries offline on a plain `http://`
  address. Away from home, nothing can reach it.
- **Nothing is emailed.** Instead of sending sign-in links by email, two pans
  writes them into its log, and you copy them from there (Step 7 shows how).
  You can add email later (see [Extras](#extras)).
- **Automatic feeds are slower, and untested.** If you connect Square (card
  payments) or Plaid (bank feeds), new activity comes in once a day at 11:00
  UTC (6 AM Eastern in winter, 7 AM in summer), a couple of minutes after
  two pans starts, or when you press **Sync now** under Settings, Money
  sources. On a hosted copy it arrives within minutes, because Square and
  Plaid can send news to a web address, and a home computer doesn't have one.
  The daily sync only happens if two pans is running at that time. These feeds
  need the internet, your own developer keys from Square and Plaid, and they
  have **not yet been tried with real keys**. Square or Plaid may also insist
  on a proper web address before they'll connect. Importing files from your
  bank works without any of this.
- **AI assistants on the web can't reach it.** The optional AI helpers inside
  two pans work (they need the internet and your own AI key, and have not yet
  been tried with real keys either). But connecting an assistant such as Claude
  or ChatGPT on the web to your books doesn't, because those run on their
  companies' computers, which can't see yours. An assistant program running on
  this same computer can, using a personal access token from Settings, AI.
- **Share links only work here.** The year-end package can make a link for
  your tax preparer, but that link only opens on this computer. Download the
  package and send the file instead.
- **Backups are up to you.** There's no company keeping a copy. See
  [Back up your books](#back-up-your-books).

## Step 1: Open a terminal

A terminal is a window where you type commands instead of clicking. You'll
use it for a handful of commands in this guide. Each one is shown in a grey
box like this:

```
git --version
```

To run one: copy it, paste it into the terminal, and press **Enter**. Wait
until the terminal is ready for the next one (you'll see the prompt, the bit
ending in `>` or `%`, again).

**Windows:** click Start, type `PowerShell`, and open **Windows PowerShell**.
To paste, right-click in the window or press **Ctrl+V**.

**Mac:** press **Command+Space**, type `Terminal`, and press Enter. To paste,
press **Command+V**.

Leave the terminal open; you'll come back to it. If you close it, open a new
one the same way. Many commands print a lot of text. That's normal. Red text
or the word "error" usually means something needs attention; the
[last section](#if-something-goes-wrong) covers the common ones.

## Step 2: Install Docker Desktop

Docker Desktop runs two pans and its database in a sealed-off box on your
computer, so you don't have to install them piece by piece.

**Windows**

1. Go to [docker.com/products/docker-desktop](https://www.docker.com/products/docker-desktop/)
   and download Docker Desktop for Windows. (Most computers need the
   "AMD64" version; pick "ARM64" only if your computer has a Snapdragon or
   other ARM processor.)
2. Open the downloaded file. When asked, leave **Use WSL 2** checked, and
   click through the installer.
3. Restart the computer if it asks you to.
4. Open **Docker Desktop** from the Start menu. Accept the agreement. You can
   choose **Skip** or **Continue without signing in** on the sign-in and survey
   screens.
5. If it says WSL needs updating, it shows a command (usually `wsl --update`).
   Run it in PowerShell, then open Docker Desktop again. If it says
   virtualization is turned off, that's a setting in your computer's start-up
   menu (BIOS); Docker's
   [troubleshooting page](https://docs.docker.com/desktop/troubleshoot-and-support/troubleshoot/topics/#virtualization)
   explains it, and a computer shop can switch it on in a minute.

**Mac**

1. Find out which kind of Mac you have: Apple menu, **About This Mac**. If it
   says **Chip: Apple M…**, you have Apple silicon; if it says **Processor:
   Intel**, you have Intel.
2. Go to [docker.com/products/docker-desktop](https://www.docker.com/products/docker-desktop/)
   and download the matching version.
3. Open the downloaded file and drag the Docker whale into **Applications**.
4. Open **Docker** from Applications. Accept the agreement and enter your Mac
   password when it asks. You can skip signing in and the survey.

**It worked when** Docker Desktop's window shows **Engine running** (bottom
left) and this command, run in a **new** terminal window, prints a version
number such as `Docker Compose version v2.x`:

```
docker compose version
```

**Recommended:** in Docker Desktop, open **Settings** (the gear), **General**,
and turn on **Start Docker Desktop when you sign in to your computer**. two pans
then starts by itself whenever your computer does.

## Step 3: Install Git

Git downloads two pans and, later, its updates.

**Windows:** go to [git-scm.com/downloads/win](https://git-scm.com/downloads/win),
download **Git for Windows** (the "64-bit Git for Windows Setup" link), open
it, and click **Next** through every screen; the defaults are right. Then
close PowerShell and open a new one.

**Mac:** in Terminal, run:

```
git --version
```

If it prints a version, Git is already there. If a box pops up offering to
install "command line developer tools", click **Install**, wait for it to
finish, and run the command again.

**It worked when** `git --version` prints something like `git version 2.47.1`.

## Step 4: Download two pans

This copies two pans into a folder called `twopans` in your home folder.

```
cd ~
git clone https://github.com/justinheinze/twopans.git
cd twopans
```

(If someone sent you the address of a different copy, use that instead of
`https://github.com/justinheinze/twopans.git`.)

**It worked when** the second command ends with `done` and, after the third,
the prompt shows you're in `twopans`. Every command from here on is run in
this folder. If you open a new terminal later, run `cd ~/twopans` first.

(two pans used to be called balance. If you set it up back then, your folder
is `balance`: use that name wherever this guide says `twopans`.)

## Step 5: Choose your settings (optional)

You can skip this step. two pans works as is.

**Sample data.** If you'd like to look around before entering anything real,
turn on demo mode. At the end of setup two pans then offers to fill your
business with a year of made-up books. You can delete that sample business
whenever you like and set up your real one; real businesses are never touched.

Windows (PowerShell):

```
Set-Content .env "DEMO_MODE=on"
```

Mac:

```
echo "DEMO_MODE=on" > .env
```

This makes a small settings file named `.env` in the `twopans` folder. Other
settings you might add to it later are listed in [Extras](#extras). After
changing it, run `docker compose up -d` again (Step 6) for it to take effect.

## Step 6: Start two pans

Make sure Docker Desktop is open and says **Engine running**, then:

```
docker compose up -d
```

The first time, this takes 5 to 15 minutes: it downloads what two pans needs
and builds it, printing a lot as it goes. **It worked when** it finishes with
lines like these:

```
 ✔ Container balance-db-1    Healthy
 ✔ Container balance-app-1   Started
 ✔ Container balance-cron-1  Started
```

The containers and the storage are named `balance`, two pans' earlier name.
That's kept on purpose, so a copy set up under either name finds its books.

Give it half a minute more to set up its database, then open your web browser
and go to **http://localhost:3000**. You should see two pans' sign-in page.

Later starts take seconds. You only need this command again after changing
settings or getting a new version; otherwise two pans starts on its own with
Docker Desktop.

## Step 7: Sign in

1. On the sign-in page, type your email address and click **Email me a sign-in
   link**. The page says a link is on its way. Nothing is actually emailed;
   the link is waiting in two pans' log instead.
2. Get the link. Either:
   - In Docker Desktop, click **Containers**, then **balance**, then
     **balance-app-1**, and look at **Logs**; or
   - in the terminal, run:

     ```
     docker compose logs app
     ```

   Near the bottom you'll see:

   ```
   [twopans] Sign-in link for you@example.com (no AUTH_RESEND_KEY, so it isn't emailed). Open it in your browser:
   http://localhost:3000/api/auth/callback/resend?callbackUrl=...&token=...&email=...
   or type this code in the installed app: ABCD-2345
   ```
3. Copy the whole line starting with `http://localhost:3000/api/auth/callback`
   and paste it into your browser's address bar. (Or type the short code into
   the box on the sign-in page.) Each link works once and for 24 hours.

**It worked when** you land on **Let's set up your books**. The first account
on your copy is always let in, and it's the owner. Now go through setup: see
[Your first steps in two pans](first-steps.md), including how to bring in your
Microsoft Money history.

You stay signed in for 30 days at a time. To skip the log next time, add a
passkey: **Settings**, **Sign-in and passkeys**, **Add a passkey**. Then
**Sign in with a passkey** uses your computer's fingerprint reader, face
unlock or password. Passkeys work at `http://localhost:3000` on this
computer; other computers on your network can't use them, because passkeys
need a secure (`https`) address.

## Everyday use

- **Open it:** go to http://localhost:3000. Bookmark it. In Chrome or Edge you
  can also install it as an app: click the install button at the right end of
  the address bar. It then opens in its own window like any other program.
- **It's not loading:** open Docker Desktop and wait for **Engine running**.
  two pans comes up by itself a few seconds later.
- **Stop it:** quit Docker Desktop, or run `docker compose stop` in the
  `twopans` folder. Your books stay where they are.
- **Add people** (a bookkeeper or front desk): Settings, Members. They sign in
  on this computer the same way, picking their link out of the log.

## Back up your books

Your books live inside Docker, not in a normal file you can see. Make a
backup file regularly (monthly, and before getting a new version) and copy it
somewhere safe, like a USB drive or cloud storage.

In the terminal, in the `twopans` folder:

```
docker compose stop
docker run --rm -v balance_balance-db:/from/db -v balance_balance-data:/from/data -v "${PWD}:/backup" alpine tar czf /backup/twopans-backup.tgz -C /from .
docker compose up -d
```

This pauses two pans for a moment and writes `twopans-backup.tgz` into the
`twopans` folder. It holds everything: the books, receipt photos, and the keys
that unlock your saved connections. Keep it private, and rename it with the
date (for example `twopans-backup-2026-12-01.tgz`) so newer ones don't
overwrite it.

**To restore** (for example on a new computer, after Steps 1 to 4): put the
backup file in the `twopans` folder, rename it `twopans-backup.tgz`, and run:

```
docker compose down
docker run --rm -v balance_balance-db:/to/db -v balance_balance-data:/to/data -v "${PWD}:/backup" alpine tar xzf /backup/twopans-backup.tgz -C /to
docker compose up -d
```

Restore onto a fresh copy only: it's meant to fill empty storage, not to merge
with books already there. Docker may print a warning that the storage "already
exists but was not created by Docker Compose"; that's fine.

## Get a newer version

Make a [backup](#back-up-your-books) first, then in the `twopans` folder:

```
git pull
docker compose up -d --build
```

The first command downloads the changes; the second rebuilds two pans (a few
minutes) and brings your database up to date. Your books and settings carry
over.

[Updating two pans](updating.md#if-you-run-two-pans-on-your-own-computer) has
the same steps in more detail, including how to go back if an update goes
wrong.

## Extras

These go in the `.env` file from Step 5, one per line, as `NAME=value`. To
edit it: on Windows run `notepad .env`, on a Mac run `open -e .env`. Save,
then run `docker compose up -d` again.

| Setting | What it does |
| --- | --- |
| `DEMO_MODE=on` | Offers a year of made-up sample books at the end of setup. Remove the line before you start real books. |
| `AUTH_RESEND_KEY=...` and `AUTH_EMAIL_FROM=two pans <onboarding@resend.dev>` | Emails sign-in links instead of putting them in the log. Get a key at [resend.com](https://resend.com): sign up, then **API Keys**, **Create API Key**, with sending access. This test sender only reaches your Resend sign-up address. |
| `AUTH_GOOGLE_ID=...` and `AUTH_GOOGLE_SECRET=...` | Adds **Continue with Google** to the sign-in page. Make them as in [Sign in with Google](host-it-online.md#sign-in-with-google-optional), using `http://localhost:3000/api/auth/callback/google` as the redirect address. With Google set up (and no Resend key), sign-in links are no longer put in the log. |
| `BALANCE_PORT=3001` | Use a different port if something else on your computer already uses 3000. Then open http://localhost:3001 and also set `APP_URL=http://localhost:3001`. |
| `SIGNUP=open` | Let anyone who can reach this computer create an account. Leave it out for invite-only. |
| `POSTGRES_PASSWORD=...` | The database's own password. Only set it before the very first start. |

Square, Plaid and AI keys are covered in [Your first steps in two pans](first-steps.md#optional-extras).

**Running it for other people over the internet** from your computer is
possible but needs a web address, HTTPS and more care. If you want that,
[putting two pans online](host-it-online.md) is simpler and safer.

## If something goes wrong

- **"docker: command not found", "docker is not recognized", or "Cannot
  connect to the Docker daemon":** Docker Desktop isn't installed or isn't
  running. Open it, wait for **Engine running**, open a new terminal, and try
  again.
- **"no configuration file provided: not found":** you're not in the
  `twopans` folder. Run `cd ~/twopans` and try again.
- **"port is already allocated" or "address already in use":** something else
  uses port 3000. Set `BALANCE_PORT` as in [Extras](#extras).
- **The page says "This site can't be reached":** two pans may still be
  starting. Wait a minute and refresh. If it still doesn't load, run
  `docker compose logs app` and look at the last lines for an error.
- **There's no sign-in link in the log:** make sure you clicked **Email me a
  sign-in link** first, then run `docker compose logs app` again. Use the
  newest link (the one nearest the bottom).
- **"That link has expired" or it doesn't work:** each link works once. Ask
  for a new one.
- **Starting over completely:** `docker compose down -v` deletes two pans'
  storage **and all your books** for good. Only do this if you mean it, and
  make a backup first.
