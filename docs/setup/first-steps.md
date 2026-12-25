# Your first steps in two pans

Once you've signed in for the first time, whether
[on your own computer](run-on-your-computer.md) or
[online](host-it-online.md), this is what comes next.

## Set up your business

two pans starts with **Let's set up your books**: a few short questions, one
at a time, taking about three minutes. They decide which screens and
categories you see, so two pans fits how your business works instead of
showing everything:

- what the business is called and what kind of business it is (massage,
  spa or wellness; a hair salon or barber; nails, skin, lashes or brows;
  fitness, yoga or pilates; photography, design or creative work; another
  personal service; apps, software and digital products; or selling on
  online marketplaces), which picks
  the starting categories and wording;
- **what else the business does**, if anything. One company can do several
  kinds of work, such as selling apps and doing photography, and two pans
  covers all of them in one set of books. A separate company is a separate
  business in two pans;
- how clients pay (card processor, cash and checks, transfers, invoices), or
  for an app business, which app stores and resellers you sell through, or
  for a marketplace seller, which marketplaces you sell on and what you sell
  there; and whether you want an automatic bank feed;
- whether you sell products and collect sales tax;
- how the business is set up for tax, which decides the questions two pans
  saves for your tax preparer;
- **whether you're bringing records over from another program**, such as
  Microsoft Money;
- whether you want the optional AI helpers (they stay off unless you say yes
  and add a key).

"Not sure yet" is always an answer, and everything can be changed later under
**Settings** (the kind of business and what else it does are under
**Settings, About the business**). Your answers also decide what's in the
menu: a one-person business doesn't see a staff page, and a business that
doesn't sell gift cards doesn't see Gift cards. The last step shows your
answers to review before you finish.

**Sample data.** If demo mode is on, the last step offers **Fill it with sample
data**. Leave it ticked to get about a year of made-up books to
click through. A sample business shows a banner on every page, and its
**Start over** button deletes it and everything in it so you can set up your
real business. Real businesses are never affected. You can also have several
businesses: the business name at the top switches between them.

## Bring in your Microsoft Money history

If you answered "Yes, from Microsoft Money" during setup, **Today** shows a
**Bring in your history** reminder. You can also find it any time under
**Import**, **Bring in your history**.

**1. Get the files out of Money.** In Money, choose **File**, **Export**,
**Loose QIF**. Export each account to its own file, and name each file after
the account (for example `Business checking.qif`). Money can't export loan or
investment accounts, and it has no other export that keeps categories.

**2. Bring them into two pans.** On the **Bring in your history** screen, add
the files. two pans reads them and lists every account and every category it
found (such as "Bills:Telephone"), with how many transactions and the totals.

**3. Match things up.** two pans guesses a match from the names, and you
confirm each one:

- each account goes to a two pans account, a new one, or is left out (for
  example a personal account);
- each category becomes one of your two pans categories, a transfer between
  your own accounts, an owner draw, "not business", or "leave in the inbox"
  to decide line by line.

**4. Bring it in.** Every transaction becomes a bank line, recorded as an
expense or a client payment, or set aside with the reason. Anything unclear,
such as a split that mixes business and personal, waits in the **Inbox** for
you. Your choices are remembered, so the next file only asks about new
categories, and bringing in the same file twice never adds anything twice.

Opening balances, investments and addresses aren't brought in, and long
numbers in payees and memos are hidden. Files can be up to 5 MB each.

The same screen reads files from **Quicken** (File, Export, QIF File),
**QuickBooks** (the Transaction Detail by Account report, saved as CSV), and
**OFX or QFX** downloads from most banks and card issuers. Bank downloads
have no categories, so those lines wait in the Inbox to be sorted. Any other
CSV file comes in through **Import**, **Import a file**.

## Day to day

- **Payment** and **Expense** record money in and out. On a computer they're
  the buttons at the top; on a phone, tap **+** at the bottom right. A new
  payment on a phone starts with the amount. For two methods, choose
  **Split payment** under **Paid by** and enter the first amount. The other
  method covers the rest until you edit it. Expenses can have a receipt
  photo or PDF attached.
- **Getting around:** on a phone, use the tabs at the bottom: **Today**,
  **Activity** (payments, expenses and deposits by day), **Reports** and
  **More** (every other page, and a search button that finds a page or a
  payment or expense by name or amount). On a computer, use the menu on the
  left, or **Search** at the top (Ctrl+K, or Cmd+K on a Mac).
- **Today** starts with the day's total and payment count. On a phone,
  swipe or tap **Next** to move through questions without answering them.
  **View all** opens the grouped Inbox. Choose **Review** to work through
  one item at a time. Check the proposed matches before confirming them together.
- **Invoices** (if your business sends them) bills a client. Each invoice
  has a private link your client opens without signing in, with a PDF to
  download. The Invoices page shows what's owed and how late.
- **Reports** has profit and loss (and how it compares with last month or
  last year), sales tax, a cash forecast with what's safe to spend, recurring
  costs, last week's summary and the rest. **Export** builds the year-end
  package for your tax preparer, and lets the owner lock a finished year.
- **The books**, also under Reports, has the balance sheet, trial balance,
  general ledger and journal. two pans works these out from what you record;
  the one thing to enter is what your accounts held when you started. See
  [The books](../the-books.md).
- **Settings, Your data** is where an owner downloads everything or deletes
  the business. Your own account (sign out everywhere, delete your account)
  is at `/account`, linked from there.
- **Settings, Members** adds people: a bookkeeper, front desk staff, or your
  tax preparer with read-only access. They sign in with their own email.
- **Light or dark:** choose under **Settings, Appearance** (on a phone, also
  on the **More** tab).

## If you sell apps or digital products

Under **Settings, Money sources**, connect the App Store (with a team API
key from App Store Connect), Stripe (with a read-only restricted key) or
Paddle, and each month comes in by itself. Or bring in the monthly files
under **Import**, **Bring in store or reseller reports**: App Store financial reports,
Google Play earnings reports and Paddle payout reports. Each store's cut and
the tax it kept are split out, and each payout matches the deposit in your
bank. **Reports**, **Profit and loss by app** shows what each app made and cost. The screens
explain where to find each key or file. **These connections haven't been
tried with real keys yet**, so expect rough edges.

## If you sell on marketplaces

Bring in each marketplace's reports under **Import**, **Bring in store or
reseller reports**: Amazon KDP payment reports, Amazon settlement reports,
Poshmark, Mercari, eBay transaction reports and Etsy monthly statements.
Each marketplace's fees, shipping labels and the sales tax it collected are
split out, and each payout matches the deposit in your bank. Bringing in a
report that overlaps an earlier one adds nothing twice.

eBay and Etsy can also come in by themselves: under **Settings, Money
sources**, enter the keys of your own developer app with that marketplace
(the screen explains how to make one) and sign in. **These haven't been
tried with real accounts yet.**

If you buy or make what you sell, **Items** keeps each item or lot with what
it cost, so the cost counts in the month it sells. **Reports** has **Profit
by marketplace**, **Profit by item**, and **Payouts**, which lines up each
marketplace's sales with its 1099-K. Your own personal things sold on the
same accounts stay off the books.

two pans records and organizes numbers. Anything that depends on a tax rule
is saved as a question for your tax preparer, not answered.

## Install it as an app

two pans can live on your phone's home screen or in your computer's dock like
any other app. Open it in a browser, then:

- **iPhone or iPad (Safari):** Share, then **Add to Home Screen**.
- **Android (Chrome):** the menu, then **Install app**.
- **Mac (Safari):** File, then **Add to Dock**.
- **Chrome or Edge on a computer:** the install button at the right end of
  the address bar.

On an installed app, a passkey is the easiest way in: add one under
**Settings**, **Sign-in and passkeys**, then use Face ID or Touch ID. The
sign-in email's short code works too: type the code into the app. Once installed, two pans can also save a payment
or expense when you're offline and send it when you're back, and send
notifications (Settings, Notifications).

Phones and other computers can only install two pans from a copy that's
[online](host-it-online.md) (an `https://` address). A copy
[on your own computer](run-on-your-computer.md) can be installed on that
computer only.

## Optional extras

None of these is needed. two pans works fully without them.

- **AI helpers** read receipts, suggest categories and answer questions about
  your books. Turn them on under **Settings, AI** and add your own key from an
  AI provider; you pay the provider directly, with a monthly spending cap in
  two pans (default $10). Client names are replaced with codes before anything
  is sent. **These haven't been tried with real keys yet.**
- **Connected assistants** let an AI assistant read (or, if you allow it,
  record into) your books, under **Settings, AI, Connected assistants**. They
  need an online copy unless the assistant runs on the same computer.
- **Square (card payments) and Plaid (bank feeds)** bring in activity
  automatically. Each needs a free developer account with that company and
  keys added to your copy's settings (`SQUARE_...` and `PLAID_...`, described
  in [.env.example](../../.env.example)), then **Settings, Money sources** to
  connect. Use their "sandbox" (test) mode first. **These haven't been tried
  with real keys yet**, so expect rough edges, and importing files from your
  bank is always available instead.
