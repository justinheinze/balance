# Apple App Store

**Monthly. Downloads by itself with a team API key, or upload the reports.**

## Option 1: Connect a key

In App Store Connect, open **Users and Access**, then **Integrations**, then **App Store Connect API**, and make a **Team key** with the **Finance** role (Admin works too). Under **Settings, Money sources** in two pans, enter:

- the **Issuer ID** (at the top of Team Keys),
- the **Key ID**,
- the key's `.p8` file, opened in a text editor and pasted in full (Apple lets you download it once),
- your **Vendor number** (at the top of Payments and Financial Reports).

Each month's financial report and sales summary then download on their own once Apple publishes them. A month with sales in other currencies waits until you upload that month's payments file, which has the exchange rates.

The connection shows the commission rate it uses under **Settings, Money sources**, and an owner can change it there with **Change commission rate**. Months recorded from then on use the new rate, and months already recorded keep theirs, so change it once the last month at the old rate is in your books. Bringing in a month by hand with a different rate also changes the rate the connection uses.

## Option 2: Upload the reports

In App Store Connect, open **Payments and Financial Reports**, pick the month, download the financial reports for all regions, and use **Download** on the payments page to get `financial_report.csv`. Bring them in together under **Import**, **Bring in store or reseller reports**, one month at a time. Add the month's Summary Sales Report from Sales and Trends to put in-app purchases under their app.

## What you'll see

A sale per product, with returns, Apple's commission and the tax Apple kept shown apart, and the deposit, which matches your bank. On a cash basis, sales count when Apple pays.

> Not yet tried with a real App Store account. If something looks off, let us know.
