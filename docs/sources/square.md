# Square

**Feed. Syncs within minutes on a copy that's online, and once a day on your own computer.**

## Connect it

Open **Settings, Money sources**, choose Square, and sign in to Square on its own page. two pans never sees your Square password. It asks Square only for permission to read your payments, orders, items, payouts and gift cards.

## What you'll see

- Each payment with what it was for, tips, refunds and Square's processing fees.
- Each payout to your bank, so it matches the deposit.
- Gift cards sold and spent, linked to their card by its last four digits, so **Balances owed** can show what's left on each card.

If you connected Square before gift cards were added, it keeps syncing without card links until you reconnect it.

## For whoever runs your copy

Square only lets registered apps connect, so the person running your copy of two pans sets up a Square app once at the [Square Developer Dashboard](https://developer.squareup.com/apps): set its OAuth redirect URL to `<your address>/api/connect/square/callback`, add a webhook pointing at `<your address>/api/webhooks/square` (payment, refund, payout, order and gift card activity events), and fill in `SQUARE_APPLICATION_ID`, `SQUARE_APPLICATION_SECRET`, `SQUARE_ENVIRONMENT` and `SQUARE_WEBHOOK_SIGNATURE_KEY`. See `.env.example`.
