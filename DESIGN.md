# balance design system: "Quiet bank" (Harbor)

The look every screen shares. New screens use these tokens and classes as they
are; add to this file before adding a new pattern.

All styles live in `src/app/globals.css`. Shared React pieces live in
`src/components/ui.tsx`. Icons come from `lucide-react`, 18 to 24 px at a 1.6
stroke, never emoji.

## The idea

balance should feel like a private bank's app: quiet, precise and calm. The
system follows the documented rules of Mercury's design language (see the
VoltAgent awesome-design-md collection), in balance's own navy "Harbor" palette:

- A near-white canvas with cool blue-grey panels and navy ink.
- **One action color.** Harbor blue fills the main pill on each screen. Every
  other action is a soft tinted pill in the same blue, never an outlined or grey
  button.
- **Light weights everywhere.** Nothing is bold in the usual sense. Rank comes
  from size and color: big light numbers, quiet labels.
- **The big number** of a page (taken today, you kept) is set large and light
  with its cents stepped back in a soft grey (`.stat` with a `.cents` span).
- A dark "night" sidebar on desktop; on phones, one floating bar at the bottom
  ("Go to" and a plus) instead of a tab bar.
- Soft amber only for things that need a look. No other accent.

It works for any appointment business (salons, wellness, fitness, nails), so
nothing in it should point at one kind of business.

## Grounded in 10 real sites

Before this pass we looked at 10 live sites that do what balance does or sit
right next to it, captured on Nov 28, 2026 at 1440 px desktop and iPhone 14
size, and measured their type, colors, buttons and spacing in the browser. The
niche, as read here: money and bookkeeping tools for small businesses (1 to 5),
calm consumer finance apps (6, 7), and booking and payment software for salons,
spas and studios (8 to 10). The notes below are reference material only
(the screenshots were not kept in the repository, since they show other
companies' sites): nothing is copied, and the rules below are balance's own.

| # | Site | What it is | Type | Colors | Buttons and space |
| --- | --- | --- | --- | --- | --- |
| 1 | Mercury | Business banking | One family (Arcadia), display at weight 480, body 14/1.4 | Dark ground in three lifts (#171721, #1e1e2a, #272735), periwinkle action | Pills, translucent tinted secondary pills, a lot of air around a few words |
| 2 | Found | Banking and bookkeeping for the self-employed | Serif display (Quincy, 400) over a plain sans (Fakt 16/24) | Near-black ink #151418, charcoal hero, sage-grey panels #eff2f0 | 48 px pills, text kept to about 370 px wide |
| 3 | Kick | Accounting | Inter Tight 72 at 500, tracked -2%; product UI at 13 to 14 px | Navy ink #0f1826, two greys (#515d71, #9aa3b1), white on #f8f9fb | Small 28 px buttons, hairline rows, huge white space |
| 4 | Wave | Small business accounting | Serif display (Stix Two, 400, tracked -1 px), sans body 16/24 | Deep navy ink #001b66 on warm paper #f9f4f1, one bright blue | Pills, product screenshot right of the headline |
| 5 | Ramp | Spend and bookkeeping | One family, one weight (Lausanne 400) everywhere, h1 64/64 | Near-black on warm grey, secondary text is ink at 60% | 34 px buttons with 6 px corners, the lime accent used once |
| 6 | Copilot Money | Personal finance app | Matter, 64 at 600 tracked -0.5 px | Navy ink #143352; secondary text is the same navy at 70% and 50% | Pills, soft pale-blue ground #f1f7fe, rounded cards |
| 7 | Monarch | Personal finance app | Light serif display (Otto, 350, tracked -3%), body 18/1.4 at 350 | Warm ink #22201d on cream #fdf8ed, one orange | 36 px pills, cards on a tinted band |
| 8 | GlossGenius | Salon and spa business software | Basel Classic 72 at 500, tracked -3%, line height 0.97 | Near-black #17150e and soft mint-white #f0f7f6, one lime | 48 px pills, full-width on phones, huge light stat numbers |
| 9 | Boulevard | Salon and spa software | Wide display face at 600, DM Sans body 14/1.5 | Black, white and one gold #c8ab7c | 6 px corners, uppercase tracked button labels |
| 10 | Fresha | Salon and spa booking | Roobert, 56 at 700; body 16/24 in grey #767676 | Near-black #141414 and white only | 48 px near-black pills, product calendar shown big |

**What makes each one work**

1. **Mercury.** Very few words on a screen, all set light and large, and the
   product shown in its dark theme with money set big. Cents sit small and
   raised after the dollars, so the eye reads the dollars first. Dark mode lifts
   surfaces by shade, not by borders.
2. **Found.** Two voices: a quiet serif for the one big line, a plain sans for
   everything you act on. Paragraphs are short and narrow. The app screenshot is
   almost all white with one dark pill.
3. **Kick.** It looks calm because it holds back: one ink, two greys, hairlines,
   and nothing tinted unless it is selected. Headings are tracked tight, so
   large type looks precise rather than loud.
4. **Wave.** Deep navy ink instead of black gives warmth and trust on a faintly
   warm ground. One bright action color, used only on the button you should press.
5. **Ramp.** One typeface at one weight. Rank comes only from size and from ink
   strength (100% vs 60%), which keeps a busy product feeling orderly.
6. **Copilot Money.** Secondary text is the main ink at lower strength, not a
   different grey, so every screen reads as one color family.
7. **Monarch.** Light weights and a warm ground make money feel unthreatening.
   Larger body text (18 px) for reading, and one accent color only.
8. **GlossGenius.** Speaks to salon owners in plain words ("Handled"), and shows
   results as very large, light numbers with tiny labels. Phone buttons are full
   width and stacked.
9. **Boulevard.** Restraint in color (black, white, one gold) makes it feel
   premium for spas; it shows real appointment pieces (times, a booked count)
   instead of abstract graphics.
10. **Fresha.** Near-black and white only, with the product carrying all the
    color. Big centered headline, two pills, then the real calendar.

**What all ten share**

- **One family or two, few weights.** 7 of 10 set display type at 500 or
  lighter, and 8 of 10 track large type tighter than normal (-0.5 px to -3%).
- **One action color, used once per view.** Everything else is ink, white or a
  tint of the ground.
- **Secondary text is a weaker ink, not a new color.** One muted step for
  secondary text, one faint step for hints.
- **Short lines.** Running text is held to 360 to 560 px even on wide screens.
- **Pills, 36 to 48 px tall.** 7 of 10 use full pills; phones stack them full
  width.
- **A faintly tinted ground**, not pure white (warm on Wave, Monarch and Ramp,
  cool on Copilot and Kick), with white panels on it.
- **Inside the product shots:** 13 to 15 px text, hairline row dividers, no
  zebra stripes, amounts right-aligned, a tinted current item in the sidebar,
  and big money set light.
- **Large gaps between groups, small gaps inside them.** Sections sit 64 to
  128 px apart on marketing pages; inside the product, 24 to 32 px.

**What balance does not take**

Hero photography, announcement bars, bright lime or orange accents, uppercase
tracked buttons and gradients. These sell the product on a website; they would
add noise to a tool someone opens every day. Three of the ten (Found, Wave,
Monarch) set big headlines in a serif. That would change balance's voice rather
than polish it, so it is noted here and not adopted.

## Polish rules (from the research)

These sharpen the Quiet bank look without changing it. Every page follows them.

1. **Tighten large type.** Headings at 20 px and up are tracked -0.01em; the
   big number is tracked -0.02em. Body text stays at normal tracking. (Kick,
   Wave, Monarch, GlossGenius.)
2. **Cents small and raised.** In the big number, the cents are 45% of the
   dollars' size, raised to the top of the figures, in `--ink-soft`. Amounts in
   tables keep full-size cents. (Mercury's app.)
3. **Short lines.** Running text, notices, hints and step intros stop at 60ch
   (about 560 px), even when the column is wider.
4. **Calmer density on desktop.** From 960 px up, table and list text is 15 px
   with 48 px rows and 13 px column labels in `--ink-muted` at `--w-ui`.
   Phones keep 16 px. (Kick, Found, Mercury product shots.)
5. **One tinted block above the first panel.** A screen shows at most one
   tinted notice above its first panel. Anything else that needs saying goes
   in a plain line of muted text: the sample-business line is a muted line with
   a hairline under it, not a tinted box.
6. **One muted step.** Secondary text is `--ink-muted` only; `--ink-faint` is
   for placeholders. No other greys for text. (Copilot, Ramp.)
7. **Buttons by size, not by weight.** From 960 px up, pills and fields are
   40 px tall (36 px for `small`); phones keep 48 px, and a form's submit goes
   full width. Labels stay at `--w-ui`. (Mercury, Monarch, Fresha.)
8. **Space between groups, not inside them.** 32 px between blocks on a page,
   48 px before a new group of panels, 8 to 12 px inside a group.
9. **The action color once per view.** One solid pill per screen area. Links
   inside running text are the only other use of `--accent` at full strength.
10. **Dark mode lifts by shade.** Ground, surface and sunk steps do the work;
    panel borders in dark mode are `--line` at most, never brighter. (Mercury.)

## Mercury details

Justin named Mercury as the closest of the ten (Nov 28, 2026), so these come
straight from its app and apply everywhere they fit:

- **Cents raised in every amount**, not only the big number: `<Money amount currency />`
  renders `.money` with the cents at 68% size, raised, in the same ink.
- **Context as small figures, not sentences.** Beside a page's big number,
  `dl.mini-stats` holds one or two label-over-figure pairs (Today: Payments,
  last week's same day by now).
- **Rows about people start with a mark.** `<Initials name />` draws a 32 px
  outlined circle with initials before the name (`div.who`), as Mercury does
  for accounts.
- Hairline dividers, no zebra stripes, amounts right-aligned, lots of air
  between the header and the first panel.

## Tokens

| Token | Light | Dark | Use |
| --- | --- | --- | --- |
| `--ground` | `#fbfcfd` | `#10171f` | The canvas |
| `--surface` | `#ffffff` | `#161f29` | Lists, panels with a border, inputs |
| `--surface-sunk` | `#e9eff5` | `#1d2833` | Tinted panels and fields, hover, the total bar, current nav item on phones |
| `--ink` | `#1b2a38` | `#e8edf2` | Text and headings |
| `--ink-muted` | `#56697c` | `#a3b0bd` | Secondary text, hints (5.7:1) |
| `--ink-faint` | `#6b7d8f` | `#8796a5` | Placeholders only |
| `--ink-soft` | `#a9b6c3` | `#5d6c7b` | The cents in a big number. Decoration only, never the only copy of a value. |
| `--line` / `--line-strong` | `#e2e8ee` / `#c9d3dd` | `#26323e` / `#364452` | Dividers / input borders |
| `--shell`, `--shell-raised` | `#121b24`, `#1c2733` | `#0b1118`, `#18222d` | The desktop sidebar and its current item |
| `--shell-ink`, `--shell-ink-muted` | `#edf1f5`, `#a3b0bd` | same | Text in the sidebar |
| `--accent` | `#2b5f8e` | `#7fb0dc` | The one action color: primary pill, links, focus |
| `--accent-soft` | blue at 10% | blue at 14% | Secondary pills, selected options, success notices |
| `--warn-soft`, `--warn-ink` | `#f6efe2`, `#6f5220` | `#35291a`, `#ecd3a6` | Needs a look: notices, `badge warn`, `mark` |
| `--danger`, `--danger-soft` | | | Errors, remove actions |

**Type.** Avenir Next, which Apple devices already have installed. Avenir Next
is a licensed font, so the repo doesn't ship it: other devices fall back to
Nunito Sans (self-hosted variable font, OFL), the closest free match. Weights:
`--w-body` 400 for text, `--w-ui` 500 (Avenir Next Medium) for labels, buttons
and links, `--w-head` 500 for headings and big numbers, `--w-strong` 600
(Demi Bold) for the rare emphasis. Don't go above 600. Scale: 13, 14, 16, 20, 28, 36 px as `--text-xs` through
`--text-2xl`, plus `--text-stat` 56 px for a page's big number. Headings 20 px and up are
tracked -0.01em, the big number -0.02em. Running text stops at 60ch. Inputs
stay at 16 px so phones don't zoom; from 960 px up, tables and lists drop to
15 px. Amounts use tabular figures, right-aligned.

**Logo.** `<BrandMark />` (three outlined stones) followed by the word
"balance", always lowercase, inside `.brand`. The word is set in Quicksand 500
(self-hosted, OFL) and only there; the mark is 1.25em tall and the word is
centred on it. Size the lockup with `font-size` on `.brand`, never the mark.

**Space.** `--space-1` to `--space-7`: 4, 8, 12, 16, 24, 32, 48. Panels pad 24
(16 on phones). 32 between blocks on a page, 48 before a new group, 8 to 12
inside a group. Touch targets are at least 48 px tall on phones; desktop pills
are 40 px (36 for `small`).

**Shape.** Buttons are pills (`--pill`). Panels and notices have 12 px corners
(`--radius`), inputs and nav items 8 px (`--radius-sm`). Badges are small pills.
No shadows on panels; only the phone's bottom bar floats (`--shadow-raised`).

**Motion.** 150 to 200 ms, `--ease`, only for state: hover, focus, the "Go to"
sheet opening. Reduced motion turns it off.

## Layout

- `src/app/b/[businessId]/layout.tsx` + `AppNav.tsx` build the shell. Desktop
  (960 px and up): a dark "night" sidebar with, top to bottom, the "+ Payment" action pill and a soft
  "+ Expense" pill, the daily loop with no label (Today, Inbox,
  Payments, Expenses, Reports), a "Tracking" group holding only what onboarding
  turned on (Practitioners, Packages, Gift cards, Deposits, Bank), and a smaller
  foot under a faint line (Import, Export, Settings, Sign out). Phone and tablet:
  the "One bar" shell. The business name sits quietly at the top and scrolls
  away (no role, no sample banner). At the bottom, one floating bar: a "Go to"
  pill and a round plus. "Go to" opens a bottom sheet (`dialog.go-sheet`) with a
  field that narrows the list as you type, the Payment and Expense pills, then
  every page this business uses as one column of 52 px rows in the rail's order,
  and a quiet foot (switch business, Sign out, the sample-business line). Plus
  opens the same sheet with only the two pills. There is no tab bar and no
  two-column menu: a new page is one more row, whatever the business type.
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
- Content column: 720 px for standalone pages, 960 px inside the app.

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
| Total | `<div className="total">` in forms, `<tr className="sum">` in tables (`sum net` for the bottom line). `.total` is a tinted bar with the label and figure; `tr.sum` draws a line above. |
| Buttons | default (a soft tinted pill), `primary` (the one solid pill), `danger`, `link`, `small`. Icon first, then a verb. One primary per screen area. |
| Form field | `label` + input/select; `p.hint` under it for help. |
| Question with options | `fieldset` + `legend` + `div.options` of `label.choice`; add `inline` for short answers like Yes/No/Not sure. |
| Repeating lines | `div.entry-line` > `div.row` (field, amount, remove button with `className="remove"` and an `X` icon), then `div.sub` for secondary fields. `div.add-row` for the add buttons. |
| Form submit | `div.submit-bar` with the primary button; it goes full width on phones. |
| Messages | `p.notice` (needs attention, soft amber), `p.notice.ok` (done), `p.error` with `role="alert"`. |
| Highlight a few words | `<mark>` around the words that need a look, inside running text (soft amber). Don't mark whole paragraphs. |
| Big number | `<p className="stat">$625<span className="cents">.00</span></p>` for the one figure a page is about. Once per page. The cents are small, raised and soft (45% size, `--ink-soft`). |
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
| Step-by-step flow | Used by onboarding. One question per screen, so every screen fits a phone (down to iPhone SE size) without scrolling; add a screen rather than a second question. One `form.wizard` holds every screen so the action gets the whole form. `main.onboarding` is a narrow column as tall as the screen: `div.wizard-top` (logo, then "Section · N of M"), a 2px `div.wizard-bar`, then one `section.wizard-step` per screen with `data-step`, the question as its `h2`, at most one short `p.hint`, and its answers in `fieldset.screen-fields` (disabled while the screen doesn't apply, so nothing it holds is sent). `div.wizard-nav` with Back and the primary Next sits under the question, and rests at the bottom of the screen on phones. No cards, no per-option hints. The review screen is one row per section (`ul.review-list`: short name, one-line summary, chevron), and each row opens that section. Screens, sections and summaries live in `src/core/onboarding-steps.ts`. |
| Number with a unit | `div.suffix-field` (add `prefix` when the unit comes first) around a `short` input and a `span` with `%` or `$`. |
| Lists, on phones | Under 960 px a list is a `DayList` (`src/components/ui.tsx`), never a table: a day heading with the day's total on the right, then 60 px rows of two lines (who or what, then one muted detail) with the amount on the right. The whole row is the link. Only a problem gets a badge ("No receipt", "Not at the bank yet"); a row with nothing wrong says nothing. Long lists show the newest 40 and a "Show older" pill. The page renders both forms: the table's card carries `wide-shell-only`. Also under 960 px, a page header's description is hidden and its actions sit on one line that scrolls sideways; the main "Record" pill is left to the plus button. |
| Inbox, on phones | Under 960 px the inbox is `InboxDeck`: one item at a time, in the order of `ANSWER_ORDER` (`src/core/needs-you.ts`). A thin top line says how many are left and offers "Skip for now"; then the item as a question (`questionFor`), one muted line of detail, and that item's own form with every control full width and stacked. One solid pill, on the question; the header's "Confirm all" turns soft. "Recently set aside" folds into a `details` line. Skips are kept for the browser session. Desktop keeps the grouped list (`wide-shell-only`). A form rendered in both places takes an id prefix so labels stay unique. |
| New payment, on phones | Under 960 px the form opens short (`.pay-short`): up to two "Same as before" rows (`recentToRepeat` in `src/core/payments.ts`: the last payment from each regular, shown only to roles that can see payments), then the amount as one large borderless field and one ruled row per answer (Client, For, With, Tip, Paid by, When), value right-aligned. Tapping a repeat fills the form and saves nothing. "More options", or anything the short form can't hold (a split, sales tax, a gift card or package, a discount), shows the whole form, which is the same state. Desktop always shows the whole form. |
| Profit and loss, on phones | Under 960 px, on its own, the report leads with a sentence (`pnlSentence` in `src/core/reports/summary.ts`) and one muted line against the period before it; a period still running says where the earlier one ended instead of measuring against it. Then "Came in" and "Went out" as `report-lines`: the four largest lines, the rest folded under "Everything else". Only the period stepper shows above the sentence; the period kinds and Compare open from "Period and compare" (a checkbox and label, no script). Any comparison shows the tables as on desktop. Desktop is unchanged. |
| Find, on phones | The "Go to" field also finds entries: two letters or an amount looks up payments and expenses by client, vendor, note or exact amount (`findInBooks` in `src/core/find.ts`, through the `findEntries` server action, a quarter second after typing stops). Matches show under the pages as "In your books", in the two-line row of the lists, newest first, six of each, with a badge only for a problem ("No receipt", "Refunded"). A role sees only what its lists show. |
| Today, on phones | When the inbox has anything, Today leads with `section.needs-you`: the count said in words ("Eleven things need you.", `needsLine` in `src/core/needs-you.ts`), then the first item as a question in one bordered card with two equal pills. A match is confirmed right there and Today reloads with the next item; anything that needs a choice gets one "Answer it" pill to the inbox. A muted "Then N more in the inbox" row follows. The day's number comes after it. With an empty inbox the number leads as on desktop. Desktop keeps the Inbox row instead (`.wide-shell-only`). |
| Today | The label, the big number, then one muted line: the count and what the same weekday last week had by this time. No action buttons on the page (Payment and Expense already sit behind the phone's plus button and in the sidebar); the empty state carries the one "Record a payment". What's waiting (inbox, history) goes in `nav.today-next`: quiet rows with a title, a hint, an optional `badge warn` count and a chevron, never tinted notices. |
| Sample business line | One short muted line at the top of every screen ("Sample business with made-up data") with Start over on the right, a hairline under it. |
| Lists on phones | Fold secondary columns (time, what) into the `hint block` under the name, so a row is name and amount on top, details under. |
| Empty state | `p.empty` inside a panel: one calm sentence saying nothing is waiting. |
| Status | `span.badge`, `badge ok`, `badge warn`. Short words: "Matched", "Missing", "Off by $2.00". |

## Don'ts

- No new colors, fonts or shadows outside the tokens. Amber only means "look at this".
- No bold weights above `--w-strong`; no outlined or grey buttons (secondary actions are soft tinted pills).
- No cards inside cards, no colored side bars on boxes, no gradients, no emoji icons.
- No eyebrow labels above headings.
- No more than one tinted notice above a screen's first panel.
- No hero photos, announcement bars or extra accent colors (see "What balance
  does not take").
- No modals for ordinary tasks; keep work inline.
- No real client, account or business data in screenshots.
