# Bank and card feed (Plaid)

**Feed. Syncs on its own within minutes on a copy that's online, and once a day on your own computer.**

## Connect it

Open **Settings, Money sources** and choose the bank feed. You sign in to your bank on Plaid's page, never in two pans. Then pick which accounts belong to the business.

## What you'll see

Each posted bank and card transaction, waiting in your inbox to be sorted or matched to a payment, payout or expense you already have. Pending transactions are skipped; the posted one comes a day or two later. two pans keeps only what bookkeeping needs: the date, amount, description and merchant name, and each account's nickname and last four digits.

If your bank asks you to sign in again, the feed shows up in your inbox on **Today**, saying to reconnect.

## For whoever runs your copy

The person running your copy of two pans makes a free [Plaid](https://dashboard.plaid.com) account once and fills in `PLAID_CLIENT_ID`, `PLAID_SECRET` and `PLAID_ENV` (see `.env.example`). Plaid's sandbox works for trying it out; real banks need Plaid to approve production access.

Don't want a feed? [Bank and card files](./bank-files.md) work just as well with a monthly download.
