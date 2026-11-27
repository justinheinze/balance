# Default categories (massage and wellness)

Seeded by `app.create_business` from migration `0006_category_seed.sql`. Each
business gets its own copy, which the owner or bookkeeper can rename, archive
or remap in the app.

**The tax lines are placeholders.** They are a starting point for a sole
proprietor or single-member LLC filing Schedule C, for the preparer to confirm.
Other entity types get no tax lines. Editing a mapping clears its placeholder
flag.

| Category | Type | On P&L | Placeholder Schedule C line |
| --- | --- | --- | --- |
| Massage services | income | yes | Line 1: Gross receipts |
| Other wellness services | income | yes | Line 1: Gross receipts |
| Retail product sales | income | yes | Line 1: Gross receipts |
| Package and membership revenue | income | yes | Line 1: Gross receipts |
| Gift card revenue (redeemed) | income | yes | Line 1: Gross receipts |
| Discounts given | income | yes | Line 2: Returns and allowances |
| Refunds to clients | income | yes | Line 2: Returns and allowances |
| Other income | income | yes | Line 6: Other income |
| Cost of retail products sold | expense | yes | Line 4: Cost of goods sold |
| Advertising and marketing | expense | yes | Line 8: Advertising |
| Vehicle expenses | expense | yes | Line 9: Car and truck expenses |
| Card processing fees | expense | yes | Line 10: Commissions and fees |
| Contract practitioners | expense | yes | Line 11: Contract labor |
| Depreciation | expense | yes | Line 13: Depreciation |
| Business and liability insurance | expense | yes | Line 15: Insurance (other than health) |
| Interest on business loans | expense | yes | Line 16b: Interest (other) |
| Accounting and legal | expense | yes | Line 17: Legal and professional services |
| Office supplies | expense | yes | Line 18: Office expense |
| Software and subscriptions | expense | yes | Line 18: Office expense |
| Equipment rental | expense | yes | Line 20a: Rent: vehicles, machinery, equipment |
| Rent | expense | yes | Line 20b: Rent: other business property |
| Repairs and maintenance | expense | yes | Line 21: Repairs and maintenance |
| Treatment supplies (oils, lotions) | expense | yes | Line 22: Supplies |
| Licenses and permits | expense | yes | Line 23: Taxes and licenses |
| Payroll taxes | expense | yes | Line 23: Taxes and licenses |
| Travel | expense | yes | Line 24a: Travel |
| Business meals | expense | yes | Line 24b: Deductible meals |
| Utilities | expense | yes | Line 25: Utilities |
| Phone and internet | expense | yes | Line 25: Utilities |
| Wages | expense | yes | Line 26: Wages |
| Linens and laundry | expense | yes | Line 27a: Other expenses |
| Cleaning and janitorial | expense | yes | Line 27a: Other expenses |
| Continuing education | expense | yes | Line 27a: Other expenses |
| Bank fees | expense | yes | Line 27a: Other expenses |
| Other expenses | expense | yes | Line 27a: Other expenses |
| Tips owed to practitioners | liability | no | none |
| Sales tax collected | liability | no | none |
| Gift cards outstanding | liability | no | none |
| Packages unredeemed | liability | no | none |
| Loan principal | liability | no | none |
| Equipment purchases | asset | no | none |
| Transfers between own accounts | asset | no | none |
| Owner contributions | equity | no | none |
| Owner draws | equity | no | none |

## Default category per line kind

| Payment line or record | Default category |
| --- | --- |
| Service | Massage services |
| Product | Retail product sales |
| Tip | Tips owed to practitioners (liability) |
| Sales tax | Sales tax collected (liability) |
| Discount | Discounts given |
| Gift card sale | Gift cards outstanding (liability) |
| Package sale | Packages unredeemed (liability) |
| Processor fee | Card processing fees |

## Questions for the tax preparer

- Is each placeholder Schedule C line right for this center? In particular: card processing fees (line 10 or 27a), software (line 18 or 27a), and linens and laundry (line 22 or 27a).
- Should discounts be reported as line 2 (returns and allowances), or netted out of line 1 gross receipts?
- If the center is not a sole proprietor or single-member LLC, which form lines should each category map to?
- Do retail product purchases go through cost of goods sold (line 4 and Part III), or are they expensed as supplies?
- Equipment purchases are kept off the P&L as an asset. Should any be expensed in the year of purchase instead of depreciated?
- Above what amount does an expense need a receipt kept? The owner sets this in Tax settings; until then the Missing receipts report lists every expense without one.
- Does the gross on each 1099-K match card payments in the books? The Payout reconciliation report shows the difference once the form's figure is entered.
- How often are sales tax returns filed (monthly, quarterly or yearly)? The Sales tax report opens on the last filing period once this is set.
- Which services and products are taxable, and at what named rates? Each payment line records taxable or not and its rate; the Sales tax report compares tax collected with taxable sales × rate. Do tips, gift card sales or package sales carry sales tax anywhere this center operates?
- Are packages and memberships income when sold, or as each session is used? On cash books Balance counts the sale as income; on accrual books it holds the sale in Packages unredeemed and moves each session to Package and membership revenue when it is used.
- When can unused gift card and package balances be counted as income, and do any have to be reported to the state as unclaimed property? Balance never writes these off on its own. An owner or bookkeeper records an expired balance from the Gift cards or Packages page; on accrual books it shows on the P&L as "Expired gift cards and packages".
