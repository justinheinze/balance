# Money sources

two pans builds your books from the places your money already moves through. Some of those places let two pans read your sales by itself (a **feed**). Others don't offer a way for any app to do that, so you download a report from them now and then and **upload** it. Either way, nothing is counted twice: bringing in the same report again, or a report that overlaps an earlier one, only adds what's new.

Onboarding asks how your business takes money and where it sells, and only the sources that fit your answers show up. You can change those answers later under **Settings, About the business**.

## At a glance

| Source | How it comes in | What you need | How often |
| --- | --- | --- | --- |
| [Square](./square.md) | Feed | A Square account. Whoever runs your copy of two pans sets up a Square app once. | Within minutes online, daily on your own computer |
| [Bank and card feed (Plaid)](./bank-feed.md) | Feed | Your bank login, entered on Plaid's page. Whoever runs your copy sets up Plaid once. | Within minutes online, daily on your own computer |
| [Bank and card files (CSV)](./bank-files.md) | Upload | A CSV download from your bank or card | Whenever you like, monthly works well |
| [Receipts by email](./receipts-by-email.md) | Email | Forward receipts to your business's private address. Whoever runs your copy sets up receiving once. | As receipts arrive |
| [Stripe](./stripe.md) | Feed | A read-only restricted key from Stripe | Daily |
| [Paddle](./paddle.md) | Feed or upload | An API key, or the payout reconciliation report | Daily, or monthly by hand |
| [Apple App Store](./app-store.md) | Feed or upload | A team API key from App Store Connect, or the monthly reports | Monthly, by itself or by hand |
| [Google Play](./google-play.md) | Upload | The monthly earnings report | Monthly |
| [Amazon KDP](./amazon-kdp.md) | Upload | The Payments report | Monthly |
| [Amazon Seller Central](./amazon-seller.md) | Upload | The settlement report (Flat File V2) | Every settlement, about every two weeks |
| [eBay](./ebay.md) | Feed or upload | Your own eBay developer keys, or the transaction report | Daily, or monthly by hand |
| [Etsy](./etsy.md) | Feed or upload | Your own Etsy app keys, or the monthly statement | Daily, or monthly by hand |
| [Poshmark](./poshmark.md) | Upload | The My Sales Report | Monthly |
| [Mercari](./mercari.md) | Upload | The sales report | Monthly |
| [Microsoft Money, Quicken, QuickBooks](./history.md) | Upload, once | An export from the old program | Once, when you switch |
| Cash, checks and anything else | Typed in | Nothing | As it happens |

## Feeds and uploads

**Feeds** sync on their own once a day, or when you press **Sync now**. On a copy that's online, Square and the bank feed also sync within minutes when something changes; a copy running on your own computer can't hear from them, so it catches up once a day. Your keys and sign-ins are encrypted and never shown again after you save them. When a feed stops working (a password changed, a key expired), it shows up in your inbox on **Today**, saying to reconnect. You set up feeds under **Settings, Money sources**.

**Uploads** go under **Import**. Bank and card files go to **Import a file**. Store and marketplace reports go to **Bring in store or reseller reports**, and each one on that screen says where to find the report. Bring files in as you downloaded them; there's no need to open or tidy them first.

## Why isn't everything automatic?

Some companies don't offer any way for an app to read your sales. Amazon KDP, Poshmark and Mercari are like that. For those, a monthly upload is the only way, for two pans or any other bookkeeping app. (Google Play has no feed in two pans yet, so it's an upload too.)

Others offer one only to developers who register an app with them. eBay and Etsy work that way, so two pans lets you register your own (it's free) and enter its keys. That keeps your copy of two pans yours, with no middleman holding access to your shop.

## Who sets up what

If a friend runs two pans for you, some feeds need a one-time setup on their side before you can connect: Square and the bank feed need the person running the copy to register with Square or Plaid, and receipts by email needs receiving turned on. Everything else (Stripe, Paddle, App Store, eBay, Etsy keys, and every upload) you do yourself from inside the app.
