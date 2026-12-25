# Contributing to two pans

Thanks for helping. two pans keeps small businesses' books, so changes go
through a pull request and a passing test run before they reach `main`.

## How to send a change

1. **Fork** this repository on GitHub (the **Fork** button, top right).
2. Clone your fork and make a branch for your change:
   ```sh
   git clone https://github.com/<your-username>/twopans.git && cd twopans
   git checkout -b my-change
   ```
3. Set up a local copy with the steps under
   [Work on the code](README.md#work-on-the-code) in the README.
4. Make your change, run the checks below, commit and push to your fork.
5. Open a pull request against `justinheinze/twopans` `main`. Say what it
   changes and why, and add screenshots for anything you can see.

The first time you open a pull request, a maintainer has to approve the test
run before it starts. After that, CI runs on its own. A pull request can merge
once the `test` check passes and a maintainer merges it.

Small, focused pull requests are easiest to review. For anything big, open an
issue first so we can agree on the approach.

## Checks to run before you push

```sh
pnpm typecheck
SCRATCH_DATABASE_URL=postgres://... db/tests/run.sh   # migrations + SQL tests, on a throwaway database
pnpm test                                             # unit, adapter and report tests
pnpm build
```

CI runs the same steps against Postgres 16 on every pull request
(`.github/workflows/ci.yml`).

## House rules

- **Fake data only.** Fixtures, tests, demo data and screenshots use made-up
  names, amounts and businesses. Never commit real customer, bank or tax data.
- **No secrets.** Never commit `.env`, `.env.local`, API keys or connection
  strings. Use placeholders like `you@example.com` in docs and tests.
- **Your own work only.** Don't add images, fonts or code you don't have the
  right to share under the [MIT license](LICENSE). Fonts need an open license
  (such as OFL) with the license file next to them.
- **Database changes** go in a new migration (`pnpm db:new <name>`), never by
  editing an existing one. Keep row-level security on every table that holds
  a business's data, and add a SQL test in `db/tests/` for new rules.
- **Design.** New screens follow [DESIGN.md](DESIGN.md). The brand name is
  always written in lowercase: two pans.
- **Stored names from the earlier name.** two pans used to be called `balance`.
  A few internal names deliberately stay `balance` so existing installations
  don't lose data, secrets or sessions on upgrade: the Docker Compose project,
  volumes, database defaults and `BALANCE_PORT` (`docker-compose.yml`,
  `scripts/docker-entrypoint.sh`, `scripts/env-init.mjs`), the setup advisory
  lock (`scripts/db-setup.mjs`), the derived-secrets salt
  (`scripts/derived-env.mjs`), the Stripe customer idempotency key prefix
  (`src/adapters/billing/index.ts`), and browser cookies/storage/cache keys
  (`balance_connect`, `balance-signin-pending`, `balance-offline*`,
  `balance-app-*`, `balance.today.card`, `balance.inbox.skipped`,
  `balance.settings-scroll`). Leave them alone.
- **AI stays optional.** Everything has to work with no AI key set.

## Security problems

Please don't open a public issue for a security problem. See
[SECURITY.md](SECURITY.md).

## License

By contributing, you agree that your contributions are licensed under the
[MIT license](LICENSE).
