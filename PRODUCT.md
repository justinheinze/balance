# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users
Inferred from the repository and the project brief, then put to Justin as "yes or correct me" on Nov 26, 2026; not yet confirmed in his own words.

- **Front desk staff** record client payments on a phone or tablet, between appointments, often standing. Speed and big touch targets matter more than density.
- **The owner and a bookkeeper** review expenses, deposits, bank lines and the monthly profit and loss on a laptop, usually in a focused sitting.
- **The tax preparer** reads printed or exported reports; they do not work in the app.

## Product Purpose
Balance is a tax-ready bookkeeping ledger for a massage and wellness center. Every dollar that comes in or goes out is recorded once, in a platform-agnostic form, so the books, deposits and bank statements agree and the preparer gets clean numbers. Success: the front desk records a split-tender payment in under a minute, and the owner can tell at a glance what is unmatched or unconfirmed.

## Positioning
Built around how a wellness center actually takes money (services, tips owed to practitioners, retail, gift cards, packages, split tenders) and around questions the business has not yet settled with its preparer, which stay visible as "Ask my preparer" instead of being silently decided.

## Operating Context
A busy front desk between clients, a back-office laptop at month end, and a printout for the tax preparer. Payment processors, banks and CSV exports feed in through adapters; nothing in the UI names a platform.

## Capabilities and Constraints
- Next.js on Vercel, Postgres on Neon with row-level security; roles are owner, bookkeeper, front desk staff, accountant (read-only).
- Onboarding answers turn features (retail, sales tax, gift cards, packages) on or off.
- Never store client health or treatment details, or full account numbers.
- The app records and organizes numbers; it gives no tax advice.
- Screenshots and examples use fake data only.

## Brand Commitments
- Product name: **Balance** (Justin, Nov 26, 2026). "Hands Off" is the project and repository name, not shown to users.
- No logo or brand colors supplied; the visual world is recorded in DESIGN.md.

## Evidence on Hand
No real customer data, testimonials or metrics. Do not invent any.

## Product Principles
1. The front desk task comes first: fewest taps, largest targets, nothing to decode.
2. Show what is unsettled (unmatched, unconfirmed, missing receipt) rather than hiding it.
3. Never guess on tax: surface the question for the preparer.
4. Same vocabulary on every screen, so new screens feel already known.

## Accessibility & Inclusion
WCAG 2.2 AA contrast, 48px touch targets, full keyboard use, visible focus, respects reduced motion and dark mode. The typeface was chosen for legibility at a glance (Atkinson Hyperlegible Next).
