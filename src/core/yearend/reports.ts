// Every report in the year-end package, as tables. Each one reads the same
// core function as its screen, so the package and the app always agree.

import { loadHomeAndMileage } from "../home-mileage";
import { headingTerms, loadTerms } from "../business-types";
import type pg from "pg";
import { contractorPayments, practitionerSummary } from "../practitioners";
import { liabilityBalances } from "../liabilities";
import { formatBps } from "../onboarding";
import { loadPreparerQuestions, preparerNotes } from "../preparer";
import { estimateWorksheet } from "../reports/estimates";
import { payoutReconciliation } from "../reports/payouts";
import { lastDay, type Period } from "../reports/period";
import { pnlReport } from "../reports/pnl";
import { appsPnl } from "../reports/apps";
import { itemProfit, marketplacesPnl, NOT_TIED } from "../reports/marketplaces";
import { inventoryYear, personalSales } from "../items";
import { BOOKS_START, journal, KIND_LABELS, postedEntries, sheetFrom, trialBalanceAt, type SheetRow } from "../journal";
import { missingReceipts } from "../reports/receipts";
import { NO_RATE, placeName, salesTaxReport } from "../reports/sales-tax";
import { taxLineSummary } from "../reports/tax-lines";
import { formatRate } from "../sales-tax";
import { money, type ReportTable, type Section } from "./table";

export interface PackageOptions {
  /** The business collects sales tax (or hasn't said it doesn't). */
  salesTax: boolean;
  /** The business has practitioners other than the owner. */
  practitioners: boolean;
  /** Card payments reach the bank as processor deposits. */
  deposits: boolean;
  /** The business works from home or travels to clients. */
  homeOrRoad?: boolean;
}

const n = (i: number) => String(i).padStart(2, "0");

/** Every report for the year. Must run inside a transaction with the user's RLS context set. */
export async function packageReports(
  db: pg.ClientBase,
  businessId: string,
  year: number,
  period: Period,
  opts: PackageOptions,
): Promise<ReportTable[]> {
  const range = { from: period.from, to: period.to };
  const through = `${period.label}, ${period.from} to ${lastDay(period)}`;
  const out: ReportTable[] = [];
  const add = (t: Omit<ReportTable, "file"> & { name: string }) => {
    const { name, ...rest } = t;
    out.push({ file: `${n(out.length + 1)} ${name}`, ...rest });
  };

  // Profit and loss.
  const pnl = await pnlReport(db, businessId, range);
  const pnlRows = (rows: { name: string; amountMinor: number; fullAmountMinor?: number }[], full: boolean) =>
    rows.map((r) => (full ? [r.name, money(r.amountMinor), r.fullAmountMinor === undefined ? null : money(r.fullAmountMinor)] : [r.name, money(r.amountMinor)]));
  add({
    name: "Profit and loss", title: "Profit and loss", subtitle: `${through}. ${pnl.basis === "accrual" ? "Accrual" : "Cash"} basis.`,
    sections: [
      { heading: "Income", columns: [{ label: "Category" }, { label: "Amount", num: true }], rows: pnlRows(pnl.income, false), total: ["Total income", money(pnl.totals.incomeMinor)] },
      {
        heading: "Expenses", columns: [{ label: "Category" }, { label: "Amount", num: true }, { label: "Before business-use share", num: true }],
        rows: pnlRows(pnl.expenses, true), total: ["Total expenses", money(pnl.totals.expensesMinor), null],
      },
      { columns: [{ label: "" }, { label: "", num: true }], rows: [], total: ["Net profit", money(pnl.totals.netMinor)] },
      ...(pnl.notOnPnl.length
        ? [{ heading: "Not on the profit and loss", columns: [{ label: "Category" }, { label: "Amount", num: true }], rows: pnlRows(pnl.notOnPnl, false) }]
        : []),
    ],
    notes: [
      ...pnl.notes,
      ...(pnl.unconfirmedSettings.length
        ? [`${pnl.unconfirmedSettings.length === 1 ? "One setting behind these figures is" : `${pnl.unconfirmedSettings.length} settings behind these figures are`} not yet confirmed with the preparer. See Questions for the preparer.`]
        : []),
    ],
  });

  // Profit and loss by app, for a business that has apps.
  const byApp = await appsPnl(db, businessId, range);
  if (byApp.apps.length > 1) {
    add({
      name: "Profit and loss by app", title: "Profit and loss by app",
      subtitle: `${through}. ${byApp.basis === "accrual" ? "Accrual" : "Cash"} basis. The columns add up to the profit and loss.`,
      sections: [
        ...byApp.apps.map((a) => ({
          heading: a.name, columns: [{ label: "" }, { label: "Category" }, { label: "Amount", num: true }],
          rows: [
            ...a.income.map((r) => ["Income", r.name, money(r.amountMinor)]),
            ["Total income", null, money(a.totals.incomeMinor)],
            ...a.expenses.map((r) => ["Expense", r.name, money(r.amountMinor)]),
            ["Total expenses", null, money(a.totals.expensesMinor)],
          ],
          total: ["Net profit", null, money(a.totals.netMinor)],
        })),
        { columns: [{ label: "" }, { label: "" }, { label: "", num: true }], rows: [], total: ["All apps and shared: net profit", null, money(byApp.totals.netMinor)] },
      ],
      notes: byApp.notes,
    });
  }

  // Profit by marketplace and by item, for a business that sells on marketplaces.
  const byMarket = await marketplacesPnl(db, businessId, range);
  if (byMarket.marketplaces.some((m) => m.key !== NOT_TIED)) {
    add({
      name: "Profit by marketplace", title: "Profit by marketplace",
      subtitle: `${through}. ${byMarket.basis === "accrual" ? "Accrual" : "Cash"} basis. The columns add up to the profit and loss.`,
      sections: [
        ...byMarket.marketplaces.map((m) => ({
          heading: m.name, columns: [{ label: "" }, { label: "Category" }, { label: "Amount", num: true }],
          rows: [
            ...m.income.map((r) => ["Income", r.name, money(r.amountMinor)]),
            ["Total income", null, money(m.totals.incomeMinor)],
            ...m.expenses.map((r) => ["Expense", r.name, money(r.amountMinor)]),
            ["Total expenses", null, money(m.totals.expensesMinor)],
          ],
          total: ["Net profit", null, money(m.totals.netMinor)],
        })),
        { columns: [{ label: "" }, { label: "" }, { label: "", num: true }], rows: [], total: ["All marketplaces and the rest: net profit", null, money(byMarket.totals.netMinor)] },
      ],
      notes: byMarket.notes,
    });
    const byItem = await itemProfit(db, businessId, range);
    if (byItem.items.length) {
      add({
        name: "Profit by item", title: "Profit by item",
        subtitle: `${through}. Each item sold, what it brought in less its share of the fees and what it cost.`,
        sections: [{
          columns: [{ label: "Sold" }, { label: "Item" }, { label: "Where" }, { label: "Sale", num: true }, { label: "Fees", num: true }, { label: "Cost", num: true }, { label: "Profit", num: true }],
          rows: byItem.items.map((r) => [r.soldOn, r.sku ? `${r.name} (${r.sku})` : r.name, r.marketplace, money(r.saleMinor), money(r.feesMinor), money(r.costMinor), money(r.profitMinor)]),
          total: ["Total", null, null, money(byItem.totals.saleMinor), money(byItem.totals.feesMinor), money(byItem.totals.costMinor), money(byItem.totals.profitMinor)],
        }],
        notes: [
          "Sales tax isn't in the sale. When one sale had several items, its amount and fees are split evenly between them.",
          ...(byItem.salesWithoutItems ? [`${byItem.salesWithoutItems === 1 ? "One marketplace sale has" : `${byItem.salesWithoutItems} marketplace sales have`} no item linked, so it isn't listed here.`] : []),
        ],
      });
    }
  }

  // Inventory (Schedule C, Part III) and sales of the owner's own things, for a business that keeps items.
  const inv = await inventoryYear(db, businessId, year);
  const own = await personalSales(db, businessId, range.from, range.to);
  if (inv.startMinor || inv.boughtMinor || inv.endMinor || own.length) {
    add({
      name: "Inventory and cost of goods sold", title: "Inventory and cost of goods sold",
      subtitle: `${year}. Read from the items recorded in two pans, at what each one cost.`,
      sections: [
        {
          columns: [{ label: "" }, { label: "Amount", num: true }],
          rows: [
            ["Inventory at the beginning of the year", money(inv.startMinor)],
            ["Items bought during the year", money(inv.boughtMinor)],
            ...(inv.keptMinor ? [["Less items taken for personal use", `-${money(inv.keptMinor)}`]] : []),
            ["Purchases", money(inv.purchasesMinor)],
            ["Inventory at the end of the year", money(inv.endMinor)],
          ],
          total: ["Cost of goods sold", money(inv.costOfGoodsSoldMinor)],
        },
        {
          heading: "How items left", columns: [{ label: "" }, { label: "Cost", num: true }],
          rows: [["Sold", money(inv.soldMinor)], ["Donated", money(inv.donatedMinor)], ["Lost, damaged or thrown out", money(inv.lostMinor)]],
        },
        ...(own.length
          ? [{
              heading: "Sales of the owner's own things (not on the profit and loss)",
              columns: [{ label: "Date" }, { label: "Items" }, { label: "Amount", num: true }],
              rows: own.map((o) => [o.date, o.items ?? "Not listed", money(o.grossMinor)]),
              total: ["Total", null, money(own.reduce((t, o) => t + o.grossMinor, 0))],
            }]
          : []),
      ],
      notes: [
        "Cost is what was paid for each item; a lot's price is split over its items. The method (cost) and whether these figures fit the business are for the preparer to confirm.",
        ...(inv.noCostCount ? [`${inv.noCostCount} item${inv.noCostCount === 1 ? "" : "s"} on hand at year end ${inv.noCostCount === 1 ? "has" : "have"} no cost recorded.`] : []),
        ...(own.length ? ["Sales of personal things usually aren't taxable when sold for less than they cost, but they may appear on a 1099-K. The preparer decides how to report them."] : []),
      ],
    });
  }

  // Tax category summary.
  const tl = await taxLineSummary(db, businessId, range);
  const lineRows = (lines: typeof tl.income) => lines.flatMap((l) => [
    [l.code ? `${l.label}${l.placeholder ? " (placeholder)" : ""}` : l.label, null, money(l.amountMinor)],
    ...l.categories.map((c) => [null, c.name, money(c.amountMinor)]),
  ]);
  add({
    name: "Tax category summary", title: "Tax category summary", subtitle: `${through}. Totals by the tax form line each category maps to.`,
    sections: [
      { heading: "Income", columns: [{ label: "Tax line", weight: 1.3 }, { label: "Category" }, { label: "Amount", num: true }], rows: lineRows(tl.income), total: ["Total income", null, money(tl.totals.incomeMinor)] },
      { heading: "Expenses", columns: [{ label: "Tax line", weight: 1.3 }, { label: "Category" }, { label: "Amount", num: true }], rows: lineRows(tl.expenses), total: ["Total expenses", null, money(tl.totals.expensesMinor)] },
    ],
    notes: tl.mappingUnconfirmed ? ["Some tax lines are placeholders the app suggested. Please review the mapping (see the categories file in data)."] : [],
  });

  // Sales tax.
  if (opts.salesTax) {
    const st = await salesTaxReport(db, businessId, range);
    add({
      name: "Sales tax", title: "Sales tax", subtitle: through,
      sections: [
        {
          heading: "Sales", columns: [{ label: "" }, { label: "Amount", num: true }],
          rows: [
            ["Services and products, after discounts and refunds", money(st.salesMinor)],
            ["Taxable", money(st.taxableMinor)],
            ["Not taxable", money(st.nonTaxableMinor)],
            ...(st.notRecordedMinor ? [["Taxable not recorded", money(st.notRecordedMinor)]] : []),
            ["Tips, gift cards, packages and room rent (not counted as sales)", money(st.otherMinor)],
            ...(st.byStoreMinor ? [["Sold by app stores and resellers (they collected and paid the tax)", money(st.byStoreMinor)]] : []),
          ],
        },
        {
          heading: "By rate", columns: [{ label: "Rate" }, { label: "Taxable sales", num: true }, { label: "Tax collected", num: true }, { label: "Taxable × rate", num: true }],
          rows: st.rates.map((r) => [
            r.rateId === NO_RATE ? "No rate recorded" : `${r.name} ${r.milliPct === null ? "" : formatRate(r.milliPct)}${r.archived ? " (retired)" : ""}`,
            money(r.taxableMinor), money(r.collectedMinor), r.expectedMinor === null ? null : money(r.expectedMinor),
          ]),
        },
        ...(st.places.length ? [{
          heading: "By where the customer was", columns: [{ label: "Place" }, { label: "Sales", num: true }, { label: "Taxable", num: true }, { label: "Tax collected", num: true }],
          rows: st.places.map((p) => [placeName(p.place), money(p.salesMinor), money(p.taxableMinor), money(p.collectedMinor)]),
        }] : []),
        {
          heading: "Owed to the state", columns: [{ label: "" }, { label: "Amount", num: true }],
          rows: [["Tax collected in the year", money(st.collectedMinor)], ["Paid to the state in the year", money(st.paidMinor)]],
          total: [`Collected and not yet paid, as of ${lastDay(period)}`, money(st.owedAtEndMinor)],
        },
      ],
      notes: ["What was recorded on each sale. Which sales are taxable, and at what rate, is for the preparer."],
    });
  }

  // Balances owed at the end of the year.
  const bal = await liabilityBalances(db, businessId, period.to);
  add({
    name: "Balances owed", title: "Balances owed", subtitle: `At the end of ${lastDay(period)}: gift cards, packages and other money held for someone else.`,
    sections: [
      {
        heading: "Gift cards", columns: [{ label: "Card" }, { label: "Client" }, { label: "Loaded", num: true }, { label: "Spent", num: true }, { label: "Adjusted", num: true }, { label: "Balance", num: true }],
        rows: bal.giftCards.cards.map((c) => [c.reference, c.client, money(c.loadedMinor), money(c.spentMinor), money(c.adjustedMinor), money(c.balanceMinor)]),
        total: ["Total", null, null, null, null, money(bal.giftCards.totalMinor)],
      },
      {
        heading: "Packages and memberships", columns: [{ label: "Package" }, { label: "Client" }, { label: "Sold" }, { label: "Sessions used" }, { label: "Price", num: true }, { label: "Balance", num: true }],
        rows: bal.packages.items.map((p) => [p.name, p.client, p.soldOn, `${p.sessionsUsed} of ${p.sessionsTotal}`, money(p.priceMinor), money(p.balanceMinor)]),
        total: ["Total", null, null, null, null, money(bal.packages.totalMinor)],
      },
      {
        heading: "Other money held", columns: [{ label: "Category" }, { label: "In", num: true }, { label: "Out", num: true }, { label: "Balance", num: true }],
        rows: bal.other.map((c) => [c.name, money(c.inMinor), money(c.outMinor), money(c.balanceMinor)]),
      },
      ...(bal.paidAheadMinor !== 0 ? [{
        heading: "Paid ahead by subscribers", columns: [{ label: "" }, { label: "Balance", num: true }],
        rows: [["Subscriptions paid for several months at once, not yet counted as income", money(bal.paidAheadMinor)]],
      }] : []),
    ],
    notes: ["two pans never writes off unused balances on its own. When they can count as income is a question for the preparer."],
  });

  if (opts.practitioners) {
    const cp = await contractorPayments(db, businessId, range);
    add({
      name: "Contractor payments", title: "Contractor payments", subtitle: through,
      sections: [{
        columns: [{ label: "Contractor" }, { label: "W-9 on file" }, { label: "Paid for work", num: true }, { label: "Of that, by credit card", num: true }, { label: "Tips paid out", num: true }],
        rows: cp.contractors.map((c) => [c.name, c.w9OnFile ? "Yes" : "No", money(c.paidMinor), money(c.paidByCardMinor), money(c.tipsPaidMinor)]),
      }, ...(cp.unmarked.length ? [{
        heading: "Paid as contract labor but not marked as a contractor",
        columns: [{ label: "Payee" }, { label: "Paid", num: true }],
        rows: cp.unmarked.map((u) => [u.name, money(u.paidMinor)]),
      }] : [])],
      notes: ["Who needs a 1099-NEC, and whether card payments and tips count, is for the preparer. two pans stores only whether a W-9 is on file, never a tax ID."],
    });
    const ps = await practitionerSummary(db, businessId, range);
    const terms = await loadTerms(db, businessId);
    add({
      name: "Tips by practitioner", title: `Tips by ${terms.person}`, subtitle: through,
      sections: [{
        columns: [{ label: headingTerms(terms).Person }, { label: "Collected", num: true }, { label: "Paid out", num: true }, { label: "Owed at year end", num: true }],
        rows: ps.rows.filter((r) => r.tipsCollectedMinor || r.tipsPaidMinor || r.tipsOwedMinor)
          .map((r) => [r.name, money(r.tipsCollectedMinor), money(r.tipsPaidMinor), money(r.tipsOwedMinor)]),
        total: ["Total", money(ps.totals.tipsCollectedMinor), money(ps.totals.tipsPaidMinor), money(ps.totals.tipsOwedMinor)],
      }],
      notes: ["Whether tips are business income is a setting for the owner and preparer."],
    });
  }

  if (opts.deposits) {
    const po = await payoutReconciliation(db, businessId, range);
    add({
      name: "Card totals and deposits", title: "Card totals and deposits", subtitle: `${through}. Compare card payments with the 1099-K from each processor.`,
      sections: [{
        columns: [{ label: "Source" }, { label: "Card payments", num: true }, { label: "Refunds", num: true }, { label: "Fees", num: true }, { label: "Deposits", num: true }, { label: "Reported on 1099-K", num: true }],
        rows: po.sources.map((s) => [s.name, money(s.cardPaymentsMinor), money(s.cardRefundsMinor), money(s.feesMinor), s.tracksDeposits ? money(s.depositsMinor) : null,
          s.reported?.grossMinor == null ? null : money(s.reported.grossMinor)]),
      }],
      notes: ["Deposits that differ from expected are usually timing: payments near year end deposit in January."],
    });
  }

  const mr = await missingReceipts(db, businessId, range);
  add({
    name: "Missing receipts", title: "Missing receipts", subtitle: mr.thresholdMinor === null ? `${through}. Every expense without a receipt.` : `${through}. Expenses at or above the owner's threshold without a receipt.`,
    sections: [{
      columns: [{ label: "Date" }, { label: "Vendor" }, { label: "Category" }, { label: "Amount", num: true }],
      rows: mr.items.map((i) => [i.date, [i.vendor, i.memo].filter(Boolean).join(", ") || "No vendor", i.categories.join(", "), money(i.amountMinor)]),
      total: ["Total", null, null, money(mr.totalMinor)],
    }],
    notes: [],
  });

  const w = await estimateWorksheet(db, businessId, year);
  add({
    name: "Estimate worksheet", title: "Estimate worksheet", subtitle: `${w.yearLabel}. Profit and estimated tax payments by period.`,
    sections: [{
      columns: [{ label: "Period" }, { label: "Net profit", num: true }, { label: "Year to date", num: true },
        ...(w.rateBps === null ? [] : [{ label: `Set aside at ${formatBps(w.rateBps)}`, num: true }]), { label: "Estimates paid", num: true }],
      rows: w.rows.map((r) => [r.label, money(r.netMinor), money(r.ytdNetMinor), ...(w.rateBps === null ? [] : [money(r.setAsideToDateMinor ?? 0)]), money(r.paidMinor)]),
    }],
    notes: ["Not a tax calculation. The set-aside figure is the owner's chosen rate times year-to-date profit."],
  });

  if (opts.homeOrRoad) {
    const h = await loadHomeAndMileage(db, businessId, year);
    const f = h.facts;
    const yesNo = (v: boolean | null) => (v === null ? "Not sure" : v ? "Yes" : "No");
    add({
      name: "Home and mileage", title: "Home workspace and mileage", subtitle: `${year}. Facts recorded by the owner.`,
      sections: [
        {
          heading: "Home workspace",
          columns: [{ label: "Fact", weight: 2 }, { label: "Recorded" }],
          rows: [
            ["Workspace (sq ft)", f?.workspaceSqFt != null ? String(f.workspaceSqFt) : "Not given"],
            ["Whole home (sq ft)", f?.homeSqFt != null ? String(f.homeSqFt) : "Not given"],
            ["Months used", f?.monthsUsed != null ? String(f.monthsUsed) : "Not given"],
            ["Used only for the business", yesNo(f?.usedOnlyForBusiness ?? null)],
            ...(f?.note ? [["Owner's note", f.note]] : []),
          ],
        },
        {
          heading: "Whole-home costs, full amounts",
          columns: [{ label: "Category", weight: 2 }, { label: "Total", num: true }],
          rows: h.homeCosts.map((c) => [c.name, money(c.amountMinor)]),
          total: ["Total", money(h.homeCosts.reduce((s, c) => s + c.amountMinor, 0))],
        },
        {
          heading: "Mileage log",
          columns: [{ label: "Date" }, { label: "Where and why", weight: 3 }, { label: "Miles", num: true }],
          rows: [...h.trips].reverse().map((t) => [t.date, t.purpose, String(t.miles)]),
          total: ["Total", `${h.trips.length} trips`, String(h.totalMiles)],
        },
      ],
      notes: ["Facts only. Whether the workspace qualifies, which method to use, what share of home costs counts and how driving is deducted are for the preparer. Home costs are kept off the profit and loss."],
    });
  }

  // The books at year end: the balance sheet, the trial balance and whatever
  // was posted by hand. Last, so the reports before them keep their numbers.
  const yearEnd = lastDay(period);
  const j = await journal(db, businessId, { from: BOOKS_START, to: period.to });
  const sheet = sheetFrom(j, yearEnd);
  const basisNote = sheet.basis === "accrual"
    ? "Accrual basis: invoices count when issued, and gift cards, packages and subscriptions paid ahead are owed until they're used."
    : "Cash basis: income counts when it's received, so unpaid invoices and unspent gift cards aren't on this sheet.";
  const sheetRows = (rows: SheetRow[]) => rows.map((r) => [
    r.stated && r.stated.on <= yearEnd ? `${r.name} (the bank's own figure was entered for ${r.stated.on})` : r.name,
    money(r.amountMinor),
    r.stated && r.stated.on <= yearEnd ? money(r.stated.amountMinor) : null,
  ]);
  const sheetColumns = [{ label: "Account", weight: 2 }, { label: "Amount", num: true }, { label: "Bank's own figure", num: true }];
  add({
    name: "Balance sheet", title: "Balance sheet", subtitle: `At the end of ${yearEnd}. ${sheet.basis === "accrual" ? "Accrual" : "Cash"} basis.`,
    sections: [
      { heading: KIND_LABELS.asset, columns: sheetColumns, rows: sheetRows(sheet.assets), total: ["Total assets", money(sheet.totals.assetsMinor), null] },
      { heading: KIND_LABELS.liability, columns: sheetColumns, rows: sheetRows(sheet.liabilities), total: ["Total liabilities", money(sheet.totals.liabilitiesMinor), null] },
      { heading: KIND_LABELS.equity, columns: sheetColumns, rows: sheetRows(sheet.equity), total: ["Total equity", money(sheet.totals.equityMinor), null] },
      { columns: [{ label: "", weight: 2 }, { label: "", num: true }], rows: [["Total assets", money(sheet.totals.assetsMinor)]], total: ["Liabilities and equity", money(sheet.totals.liabilitiesMinor + sheet.totals.equityMinor)] },
    ],
    notes: [
      ...(sheet.hasOpening ? [] : ["No opening balances have been entered, so these figures count only what is recorded in the books, starting from nothing. Bank, card and owner balances will not match statements until opening balances are posted."]),
      ...(sheet.differenceMinor === 0 ? [] : ["Total assets and liabilities plus equity differ. That is a fault in the software, not in the books; please report it."]),
      basisNote,
      "Worked out from the same records as the profit and loss. It doesn't decide how anything is taxed.",
    ],
  });

  const tb = trialBalanceAt(j, yearEnd);
  add({
    name: "Trial balance", title: "Trial balance", subtitle: `At the end of ${yearEnd}. Income and expenses from ${tb.yearStart}.`,
    sections: [{
      columns: [{ label: "Account", weight: 2 }, { label: "Type" }, { label: "Debit", num: true }, { label: "Credit", num: true }],
      rows: tb.rows.map((r) => [r.account.name, KIND_LABELS[r.account.kind], r.debitMinor ? money(r.debitMinor) : null, r.creditMinor ? money(r.creditMinor) : null]),
      total: ["Total", null, money(tb.debitMinor), money(tb.creditMinor)],
    }],
    notes: ["Balance sheet accounts show what they held at year end; income and expenses show the fiscal year only, with everything earned before it on one line."],
  });

  const posted = await postedEntries(db, businessId, range);
  if (posted.length) {
    add({
      name: "Journal entries posted by hand", title: "Journal entries posted by hand", subtitle: `${through}. Opening balances and adjustments; everything else in the books comes from the records themselves.`,
      sections: [...posted].reverse().map((e) => ({
        heading: `${e.date}  ${e.memo}${e.opening ? " (opening balances)" : ""}${e.voided ? ` (voided ${e.voided.on}${e.voided.reason ? `: ${e.voided.reason}` : ""})` : ""}`,
        columns: [{ label: "Account", weight: 2 }, { label: "Note", weight: 2 }, { label: "Debit", num: true }, { label: "Credit", num: true }],
        rows: e.lines.map((l) => [l.name, l.note, l.debitMinor ? money(l.debitMinor) : null, l.creditMinor ? money(l.creditMinor) : null]),
        total: [`Posted ${e.postedOn}${e.postedBy ? ` by ${e.postedBy}` : ""}`, null, money(e.lines.reduce((t, l) => t + l.debitMinor, 0)), money(e.lines.reduce((t, l) => t + l.creditMinor, 0))],
      })),
      notes: ["Voided entries are listed and marked; they are not counted in any report."],
    });
  }

  return out;
}

/** The preparer questions, with the current setting and whether the preparer confirmed it. */
export async function questionsTable(db: pg.ClientBase, businessId: string): Promise<ReportTable> {
  const { questions, confirmed } = await loadPreparerQuestions(db, businessId);
  const notes = await preparerNotes(db, businessId, null);
  const who = { owner: "Owner", accountant: "Accountant" } as const;
  const section: Section = {
    columns: [{ label: "Question", weight: 3 }, { label: "Current setting", weight: 2.2 }, { label: "Confirmed", weight: 0.9 }, { label: "Notes", weight: 2.4 }],
    rows: questions.map((q) => [
      q.question, q.currentSetting ?? null, confirmed[q.topic] ? String(confirmed[q.topic]) : "No",
      (notes.get(q.topic) ?? []).map((n) => `${who[n.authorRole]}, ${n.createdAt.toISOString().slice(0, 10)}: ${n.body}`).join(" | ") || null,
    ]),
  };
  return {
    file: "Questions for the preparer", title: "Questions for the preparer",
    subtitle: "Settings the owner chose or left for you to decide. The app records and organizes numbers; it doesn't give tax advice.",
    sections: [section], notes: [],
  };
}
