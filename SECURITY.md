# Security

two pans holds financial records, so security problems matter. If you find one,
please report it privately rather than in a public issue:

- Use **Report a vulnerability** on this repository's **Security** tab, where
  GitHub offers it, or
- contact the maintainer directly through GitHub.

Include what you found, how to reproduce it, and what it could expose. Please
give a reasonable chance to fix it before sharing details publicly.

## Running your own copy

Each copy of two pans is run by whoever deployed it; the maintainers can't see
or reach anyone else's data. If you host one:

- Keep `DATABASE_URL_OWNER` off the deployed app. The app should connect only
  as the role `pnpm db:setup` creates.
- Keep `CONNECTION_SECRETS_KEY`, `AUTH_SECRET` and `CRON_SECRET` secret, and
  never commit `.env.local`.
- Turn `DEMO_MODE` off before real businesses use it.
- Pull updates and run `pnpm db:setup` regularly.
