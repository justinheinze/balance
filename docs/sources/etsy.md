# Etsy

**Feed (daily) with your own Etsy app, or upload monthly.**

## Option 1: Upload the monthly statement

1. In Shop Manager, open **Finances**, then **Monthly statements**.
2. Pick the month and choose **Download CSV**.
3. In two pans, open **Import**, then **Bring in store or reseller reports**, choose **Etsy**, and upload it as it is.

Bring in each month. Bringing a month in again adds nothing.

## Option 2: Connect a feed

Etsy only lets registered apps read a shop's finances, so you make your own (it's free):

1. At [etsy.com/developers](https://www.etsy.com/developers), open **Your apps** and create an app.
2. In two pans, open **Settings, Money sources**, find Etsy, and add the address it shows as one of your app's callback URLs.
3. Enter the app's **keystring** and **shared secret** in two pans, then sign in to Etsy when asked.

Etsy's sign-in lasts 90 days between syncs, so a shop that syncs daily stays connected. The feed starts the day after the last statement you already brought in.

> The Etsy feed hasn't been tried with a real shop yet. If something looks off, use the statement upload and let us know.

## What you'll see

Each sale (counted when the order ships) with shipping and Etsy's processing fee, the sales tax Etsy collected (held apart), refunds, listing, ad, label and subscription fees, and each deposit to your bank.
