# Stripe

**Feed. Syncs daily.**

## Connect it

1. In Stripe, open **Developers**, then **API keys**, and create a **restricted key**.
2. Give it **Read** access to Balance, Charges, Refunds and Payouts. It starts with `rk_live_`.
3. For more detail, also give it Read access to Checkout Sessions, Invoices and Products. Then each sale also says which product it was for and how much was sales tax.
4. In two pans, open **Settings, Money sources**, choose Stripe, and paste the key.

The key can only read, never move money.

## What you'll see

Each payment, refund and Stripe fee, and each payout with what it contains, so it matches your bank deposit to the cent. two pans keeps ids, amounts, dates, and card brand and last four, never customer names, emails or addresses.

> Not yet tried with a real Stripe account. If something looks off, let us know.
