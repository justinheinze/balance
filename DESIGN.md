# Balance design system: "Day book"

The look every screen shares. New screens use these tokens and classes as they
are; add to this file before adding a new pattern.

All styles live in `src/app/globals.css`. Shared React pieces live in
`src/components/ui.tsx`. Icons come from `lucide-react`, 18 to 24 px, never emoji.

## The idea

An appointment book that does the math. Balance is used by one owner between
clients, so it should feel like the book on the front desk, not like software:
blue-black ink on cool paper, sheets with ruled lines, and a **yellow
highlighter** that marks whatever still needs a look (unmatched, unconfirmed,
waiting on the preparer, the page you're on). Totals take the bookkeeper's
**double underline**. That's the whole vocabulary. There is no colored chrome:
the side rail and phone header are the page itself, set off by a ruled line.

It works for any appointment business (salons, wellness, fitness, nails), so
nothing in it should point at one kind of business.

## Tokens

| Token | Light | Dark | Use |
| --- | --- | --- | --- |
| `--ground` | `#f4f6f9` | `#10142a` | The page, rail and header |
| `--surface` | `#fdfdfe` | `#161b35` | Sheets (panels), inputs |
| `--surface-sunk` | `#eceff5` | `#1d2343` | Hover, disabled, quiet blocks |
| `--ink` | `#1c2763` | `#e4e8f8` | Text and headings |
| `--ink-muted` | `#4f5986` | `#a9b0d2` | Secondary text, hints (6.6:1) |
| `--ink-faint` | `#69729c` | `#8b93bb` | Placeholders only |
| `--line` / `--line-strong` | `#dfe3ee` / `#c2c9db` | `#272e55` / `#3a4373` | Ruled lines / input borders, the rail's edge |
| `--hi` | `#fff27a` | `#f3e45c` | The highlighter: current nav item, selected option, "needs a look" badges, `mark` |
| `--hi-soft` | `#fff7b8` | `#3d3a1c` | Notices that need attention |
| `--hi-ink` | `#1c2763` | `#1c2763` | Text on the highlighter (dark in both themes) |
| `--accent` | `#1c2763` | `#cdd4ff` | Primary buttons and links: actions are written in ink |
| `--accent-soft` | `#e6e9f5` | `#252c55` | Success notices, the sample-business banner |
| `--stripe` | `#1c2763` | `#cdd4ff` | The double underline on totals |
| `--margin` | `#d4473d` | `#e86a5f` | The red margin rule. Reserved for the "now" line on Today. |
| `--danger`, `--danger-soft` | | | Errors, remove actions |

Color strategy: ink and paper, plus one highlighter. Yellow always means "look
at this" or "you are here", never decoration. The red margin rule is used once.
Don't add a third accent.

**Type.** One family, Schibsted Grotesk (self-hosted, OFL), 800 for headings,
600 for labels and links, 400 for text. Scale (1.25): 13, 15, 16, 20, 25, 34 px
as `--text-xs` through `--text-2xl`. Inputs stay at 16 px so phones don't zoom.
Amounts use the face's proportional figures, right-aligned: its tabular set
spaces out the colon and decimal point, which reads badly in times and money.

**Space.** `--space-1` to `--space-7`: 4, 8, 12, 16, 24, 32, 48. Panels pad 24
(16 on phones). Touch targets are at least 48 px tall.

**Shape.** Buttons are pills (`--pill`), sheets and inputs have small corners
(`--radius-sm` 6 px, `--radius` 10 px for the More sheet), badges and notices
are nearly square like a sticky tab. No shadows on sheets; only the More sheet
floats (`--shadow-raised`).

**Motion.** 150 to 200 ms, `--ease`, only for state: hover, focus, the "More"
sheet opening. Reduced motion turns it off.

## Layout

- `src/app/b/[businessId]/layout.tsx` + `AppNav.tsx` build the shell. Desktop
  (960 px and up): a paper side rail ruled off from the content with, top to bottom, two quiet
  "+ Payment" / "+ Expense" buttons, the daily loop with no label (Today, Inbox,
  Payments, Expenses, Reports), a "Tracking" group holding only what onboarding
  turned on (Practitioners, Packages, Gift cards, Deposits, Bank), and a smaller
  foot under a hairline (Import, Export, Settings, Sign out). Phone and tablet:
  a paper header with the business name, and a bottom tab bar with Today,
  Payment, Expense, Reports and More; the More sheet repeats the rail's groups in
  two columns so it fits without scrolling.
  Settings is one entry: `/settings` is a hub (`LinkList`) built from
  `settings/sections.ts`, and every settings screen gets a "Settings" back link
  from `settings/layout.tsx`. Add a settings screen there, not to the rail.
  Everything AI-related is one entry, "AI (optional)": `/settings/ai` is a
  second hub (helpers and keys, connected assistants) whose screens get an "AI"
  back link instead. Put any new AI setting there; in-context AI buttons stay
  on their own screens and only render when that helper is on and has a key.
  Add any other screen by adding one item to `groups` (or `utility` for an
  occasional tool) in the layout, behind the same `can(role, …)` check as its
  page. Keep the unlabeled first group to five entries.
- Content column: 720 px for standalone pages, 880 px inside the app.

## Components

| Pattern | How |
| --- | --- |
| Page title | `<PageHeader title description actions />`. Actions go on the right; the main one is `className="button primary"`. |
| Detail page | `<BackLink href>Expenses</BackLink>` above the `PageHeader`. |
| Month switch | `<MonthNav prevHref prevLabel current nextHref nextLabel />` |
| Report period | `<PeriodNav period ctx keep? />` on every report: a segmented Month / Quarter / Year / Custom switch, then the previous / current / next pills. Custom shows two date fields and Show. Read the period with `reportPage()` from `src/lib/reports.ts`. |
| List of destinations | `<LinkList items />` inside a panel: each row is a title, one line on what it answers, an optional badge, and a chevron; the whole row is the link. Used by the Reports hub. |
| Small editable list (named rates) | `.rate-row` grid: name, value, then Save and Retire. A value already used on records is read-only with a one-line reason under it; retired items sit below under "Retired" with a "Bring back" link. Used for sales tax rates on Tax settings. |
| Report page | `BackLink` to Reports, `PageHeader`, a `print-only` h2 with the period, `PeriodNav`, a `p.notice` for anything unconfirmed with the preparer, then one panel per section with `tr.sum` totals. |
| Panel | `<section className="card">` with an `h2` first. Never nest panels. |
| Table | Inside a panel it bleeds to the panel edges. `th`/`td` with `className="num"` for amounts, `nowrap` for dates. |
| Total | `<div className="total">` in forms, `<tr className="sum">` in tables (`sum net` for the bottom line). This draws a ruled line above and double-underlines the figure. |
| Buttons | default (secondary), `primary`, `danger`, `link`, `small`. Icon first, then a verb. One primary per screen area. |
| Form field | `label` + input/select; `p.hint` under it for help. |
| Question with options | `fieldset` + `legend` + `div.options` of `label.choice`; add `inline` for short answers like Yes/No/Not sure. |
| Repeating lines | `div.entry-line` > `div.row` (field, amount, remove button with `className="remove"` and an `X` icon), then `div.sub` for secondary fields. `div.add-row` for the add buttons. |
| Form submit | `div.submit-bar` with the primary button; it goes full width on phones. |
| Messages | `p.notice` (needs attention, on the soft highlighter), `p.notice.ok` (done), `p.error` with `role="alert"`. |
| Highlight a few words | `<mark>` around the words that need a look, inside running text. Don't highlight whole paragraphs. |
| Long hint | `span.hint.block` (or `.choice .hint.block`) puts a hint on its own line under a label or option. |
| Setup steps | `ul.source-steps` of `li.source-step`: an icon, a title, one line on what happens, and the step's button on the right. Connected sources are `div.source-conn` cards with status, last sync and Sync / Disconnect. |
| Review items | `ul.inbox-items` of `li.inbox-item`: date, description and amount on top, then the actions (one primary, the rest secondary), then a small "Set aside" form with a reason. Group items under an `h2` per kind with a count. |
| Filter above a list | `form.filter-row` with `method="get"`: a label, one select or date field, and a Show button. Used by Packages (client) and Balances owed (as-of date). |
| List with one action per row | `ul.package-list` of `li`: who and what (a link, then a `hint block`), a status badge, then a small button in its own form. On phones the button goes full width under the row. Used for "Use a session". |
| Short fields side by side | `div.field-row` around two or three label + input pairs (date, count, practitioner). Wraps on phones. |
| Badge in a table cell | `span.badge` right after the cell text or link; the cell rule adds the gap. Used for "W-9 on file" / "No W-9" and "Not set". |
| Wide table on phones | Give a column that repeats a figure shown elsewhere on the page `className="wide-only"` on its `th` and `td`s; it is hidden under 520 px. Used for "Year to date" on the Estimate worksheet. |
| Background job list | `ul.package-builds` of `li`: the name in `strong` with a status badge ("Building…", "Ready", "Didn't finish"), a `hint block` with when and how big, then `div.package-actions` (Download, Share a link, Try again). While anything is building, `<AutoRefresh />` refreshes the page. Used for year-end packages on Export. |
| One-time secret link | `div.share-link`: a label saying how long it works, a read-only input with a Copy button (`div.share-row`), and a hint that it isn't shown again. |
| Question with confirmation and notes | `ol.preparer-questions` of `li`: the question, a "Confirmed <date>" `badge ok`, the current setting as a `hint block`, then `ul.notes` (who, when, text, Withdraw on your own), then `div.question-actions` with "Mark confirmed" and a `details.add-note`. Owner and accountant only. |
| Undone row | `tr.voided`: muted and struck through, with an "Undone" badge. |
| Correct or expire a balance | `<AdjustForm>` inside a `details` under the balance it changes, owner and bookkeeper only. |
| Step-by-step flow | Used by onboarding. One `form.wizard` holds every step so the action gets the whole form. `div.wizard-progress` (Step N of M, then a segmented bar), one `section.card.wizard-step` per step with `data-step`, an `h2` and a one-line `p.step-intro` on why Balance asks, then `div.wizard-nav` with Back and the primary Next. On phones the nav sticks to the bottom of the screen. Follow-up questions go in `fieldset.reveal`, hidden and disabled until an earlier answer calls for them. The last step reviews every answer in `div.review-group`s with a Change button. Steps, their order and review summaries live in `src/core/onboarding-steps.ts`. |
| Number with a unit | `div.suffix-field` (add `prefix` when the unit comes first) around a `short` input and a `span` with `%` or `$`. |
| Empty state | `p.empty` inside a panel: one calm sentence saying nothing is waiting. |
| Status | `span.badge`, `badge ok`, `badge warn`. Short words: "Matched", "Missing", "Off by $2.00". |

## Don'ts

- No new colors, fonts or shadows outside the tokens. Yellow only means "look at this" or "you are here".
- No cards inside cards, no colored side bars on boxes, no gradients, no emoji icons.
- No eyebrow labels above headings.
- No modals for ordinary tasks; keep work inline.
- No real client, account or business data in screenshots.
