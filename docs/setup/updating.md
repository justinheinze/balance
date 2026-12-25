# Updating two pans

two pans keeps getting new features and fixes. This page shows how to bring
them into your copy, how to make a backup first, and what to do if an update
goes wrong.

- [Will an update change my books?](#will-an-update-change-my-books)
- [How often to update](#how-often-to-update)
- [If you run two pans on your own computer](#if-you-run-two-pans-on-your-own-computer)
- [If you put two pans online](#if-you-put-two-pans-online)
- [If something goes wrong](#if-something-goes-wrong)

## Will an update change my books?

No. An update changes two pans' code. Your books stay where they are, in your
database, and carry over as they were.

Some updates need new places in the database to keep new things, such as
invoices or app sales. two pans adds those itself the first time the new
version starts. It only ever adds: it doesn't delete, rewrite or move anything
you've entered. If that step fails partway, it's undone completely, and the
new version doesn't start, so your books are never left half-changed.

This has been tested: a copy from late November 2026, filled with a year of
sample books, was updated to the newest version. Every record was unchanged,
and the profit and loss showed the same totals to the cent.

Even so, **make a backup before you update**. It takes a minute, and it's
the one thing that can always put you back where you were.

> **balance is now called two pans.** If you set up your copy before the name
> changed, a few things keep the old name and work the same: your folder and
> your GitHub repository are called `balance`, and the update button on GitHub
> is **Get the latest balance**. Use the old name wherever this page says
> `twopans` or **Get the latest two pans**.

## How often to update

Whenever you like. There's no need to take every update as it comes out. You
can skip as many as you want: one update brings you all the way to the newest
version, however far behind you are.

To see what's new, look at the
[list of changes](https://github.com/justinheinze/twopans/commits/main) on
GitHub. The newest is at the top.

A good habit is to update when you have ten minutes to look around afterwards,
not right before you need two pans for something important.

## If you run two pans on your own computer

You'll use the terminal, as in the
[setup guide](run-on-your-computer.md#step-1-open-a-terminal) (PowerShell on
Windows, Terminal on a Mac). Make sure Docker Desktop is open and says
**Engine running**.

**1. Go to the folder two pans is in:**

```
cd ~/twopans
```

**2. Make a backup.** This pauses two pans for a moment and writes
`twopans-backup.tgz` into the folder:

```
docker compose stop
docker run --rm -v balance_balance-db:/from/db -v balance_balance-data:/from/data -v "${PWD}:/backup" alpine tar czf /backup/twopans-backup.tgz -C /from .
```

Rename the file with today's date, for example
`twopans-backup-2026-12-09.tgz`, so a later backup doesn't overwrite it. (More
on backups: [Back up your books](run-on-your-computer.md#back-up-your-books).)

**3. Download the new version:**

```
git pull
```

**It worked when** it lists the files that changed, or says `Already up to
date` (then you have the newest version already, and you can run step 4 to
start two pans again).

**4. Rebuild and start two pans:**

```
docker compose up -d --build
```

This takes a few minutes. When it's done, go to http://localhost:3000 as
usual. The first start after an update also brings your database up to date;
if the page doesn't load straight away, wait a minute and refresh.

**It worked when** you can sign in and your books are there. You stay signed
in through updates, and your saved connections, receipt photos and settings
carry over.

### Going back to the version you had

If the new version has a problem you can't work around, you can go back to the
version you had and the backup you made in step 2. Anything you entered after
updating is lost, so note it down first.

Put the backup file in the `twopans` folder, rename it `twopans-backup.tgz`,
and run, in the `twopans` folder:

```
docker compose down
git reset --hard ORIG_HEAD
docker run --rm -v balance_balance-db:/to/db -v balance_balance-data:/to/data -v "${PWD}:/backup" alpine sh -c "find /to/db /to/data -mindepth 1 -delete && tar xzf /backup/twopans-backup.tgz -C /to"
docker compose up -d --build
```

The second command returns two pans' code to the version you had before your
last `git pull` (it also throws away any changes made to two pans' own files;
your `.env` settings file isn't affected). The third empties two pans' storage
and fills it from the backup. The last rebuilds the older version and starts
it.

## If you put two pans online

The update happens on GitHub and Vercel, in your web browser. Nothing to
install.

**1. Make a backup.** Neon, where your books are kept, can save a copy of your
database (a "snapshot"). The free plan keeps one at a time, which is all you
need.

1. In Vercel, open your project, then **Storage**, click your Neon database,
   and **Open in Neon**.
2. In Neon, click **Backup & restore** in the left-hand menu.
3. If there's already a snapshot listed from a past update, delete it (the
   **⋯** next to it, **Delete**).
4. Click **Create snapshot**. It's ready within a few seconds.

Neon also keeps the last 6 hours of changes on the free plan, so if something
looks wrong right after an update, it can rewind to just before it.

**2. Get the new version:**

1. Go to your `twopans` repository on GitHub (github.com, your picture at the
   top right, **Your repositories**, `twopans`).
2. Click the **Actions** tab. If GitHub asks, click to enable workflows.
3. In the list on the left, click **Get the latest two pans**, then **Run
   workflow**, and **Run workflow** again in the box that opens.
4. Wait a minute for it to show a green tick. It copies the newest version of
   two pans into your repository, and Vercel starts deploying it straight away.

**3. Watch it go live.** In Vercel, open your project's **Deployments**. The
newest one brings the database up to date, then goes live. It's done when it
says **Ready**, usually within five minutes. Open your site and check your
books are there.

If the database step fails, that deployment fails and your site keeps running
the previous version, with the database untouched. The build log (click the
failed deployment) says what went wrong.

**If you keep the database owner's connection out of Vercel.** Some people
do, so the running site never holds it. Then the deploy can't bring the
database up to date itself, and something else has to:

1. On GitHub, open your repository's **Settings**, **Secrets and variables**,
   **Actions**, and add a secret named `DATABASE_URL_OWNER` with the owner's
   direct connection string from Neon.
2. From then on the **Migrate database** workflow brings the database up to
   date whenever a new version arrives. You can also run it by hand from the
   **Actions** tab.

The deploy waits up to seven minutes for that to finish. If the database is
still behind, the deploy fails and the previous version stays live, so new
code never meets an old database.

Either way, `https://<your address>/api/health` answers `200` when the site
can reach its database and the database is up to date, and `503` when it
isn't.

The update replaces two pans' files in your GitHub repository with the new
version. That's what you want unless you've changed the code yourself. Your
books live in Neon and your settings in Vercel, and neither is affected.

### Going back to the version you had

- **To go back to the previous version of the site:** in Vercel, open
  **Deployments**, click the **⋯** next to the deployment before the update,
  and choose **Instant Rollback**. Your site switches back in seconds. The
  older version works with the updated database, so your books, including
  anything entered since the update, stay as they are.
- **To put the books back as they were before the update** (only if they look
  wrong, which an update shouldn't do): in Neon, **Backup & restore**, click
  the **⋯** next to your snapshot, choose **Restore**, then **One-step
  restore**. Your site keeps working with the same database settings. Anything entered
  since the snapshot is lost, so note it down first.

After a rollback, Vercel stops putting new versions live on its own, so your
site stays on the older version until you say otherwise. When a fix is out,
run **Get the latest two pans** again, wait for the new deployment to say
**Ready**, then on your project's main page click **Manage** on the
production tile, pick that newest deployment, and click **Confirm**. New
versions go live on their own again from then on.

## If something goes wrong

**On your own computer**

- **`git pull` says "Your local changes would be overwritten":** a file of
  two pans' own was changed in your folder. If you didn't mean to change it,
  run `git checkout -- .` to put two pans' files back (your `.env` settings
  file and your books aren't affected), then `git pull` again.
- **`docker compose up` stops with an error while building:** check your
  internet connection and that Docker Desktop is running, then run it again.
  Your books aren't touched until the new version has built.
- **The page doesn't load after updating:** run `docker compose logs app` and
  look at the last lines. "Database setup failed" means the database couldn't
  be brought up to date, and the new version didn't start. Copy the message
  and ask whoever helps you with two pans, or go back to the version you had
  (above).

**Online**

- **"Get the latest two pans" isn't in the Actions list:** your copy was made
  before it existed. Ask whoever helps you with two pans to add the file
  `.github/workflows/get-latest.yml` from two pans' repository to yours.
- **"Get the latest two pans" fails:** open the failed run for its message. If
  it says workflows are disabled, enable them on the Actions tab and run it
  again.
- **Vercel says "Deployment Blocked" and mentions the commit author:** on
  Vercel's free plan, only your own changes deploy. Copies made before
  December 2026 have an older **Get the latest two pans** that signs its change
  as a GitHub robot. Replace your copy's `.github/workflows/get-latest.yml`
  with the one from two pans' repository (on GitHub: open the file in your
  repository, click the pencil, paste the new contents, **Commit changes**),
  then run it again.
- **The deployment fails at "Setting up the database":** the build log says
  why, and your site keeps running the previous version. See
  [If something goes wrong](host-it-online.md#if-something-goes-wrong) in the
  setup guide.
