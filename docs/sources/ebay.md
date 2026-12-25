# eBay

**Feed (daily) with your own developer keys, or upload monthly.**

## Option 1: Upload the transaction report

1. In Seller Hub, open **Payments**, then **Reports**.
2. Create a **Transaction report** for the months you want and download the `.csv`.
3. In two pans, open **Import**, then **Bring in store or reseller reports**, choose **eBay**, and upload it as it is.

Overlapping reports are fine; nothing is counted twice.

## Option 2: Connect a feed

eBay only lets registered developer apps read a seller's finances, so you make your own (it's free):

1. At [developer.ebay.com](https://developer.ebay.com), open **Application Keys** and create a **Production** keyset.
2. In two pans, open **Settings, Money sources**, find eBay, and copy the address it shows.
3. Back at eBay, next to the keyset open **User Tokens**, then **Get a Token from eBay via Your Application**, and add eBay redirect URL settings. Set its **auth accepted URL** to the address from step 2.
4. Enter the **App ID**, **Cert ID** and the **RuName** eBay gives you in two pans, then sign in to eBay when asked.

The feed starts the day after the last report you already brought in, so nothing overlaps. eBay asks for signed requests from sellers in the EU and UK, which the feed doesn't do yet, so those sellers use the report upload.

> The eBay feed hasn't been tried with a real seller account yet. If something looks off, use the report upload and let us know.

## What you'll see

Each sale with its item price, the shipping the buyer paid, the sales tax eBay collected (held apart), and each eBay fee; refunds, shipping labels and other charges; and each payout to your bank.
