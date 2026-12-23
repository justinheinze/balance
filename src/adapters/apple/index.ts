// App store adapter (Apple App Store): one fiscal month at a time, from the
// month's financial reports and payments file, uploaded together.
//
// parseFiles() reads the files into one raw event per month (see reports.ts),
// keyed by the month's last day, so bringing the same month in twice adds
// nothing. normalize() turns it into a payment per product, its returns, the
// store's commission and the tax it kept, and the deposit (normalize.ts).
// The automatic feed (api.ts, a team API key entered on Money sources)
// downloads each closed month's report. Months here go by their calendar name
// ("2026-10" is Apple's October, which may start or end a few days off the
// calendar's); only api.ts knows Apple's own period numbers. A month with
// sales only in the business's currency is recorded with a guessed deposit
// date. A month with other currencies waits, stored as is, until the payments
// file (which has the exchange rates) is brought in on the Store reports page.
// The feed also downloads the month's sales summary, which names the app each
// in-app purchase and subscription belongs to, so they land under their app.

import { DateTime } from "luxon";
import { z } from "zod";
import type { Adapter, Connection, RawEvent, RawEventInput, UploadedFile, BusinessContext } from "@/core/adapter";
import { AdapterInputError } from "@/core/adapter";
import { DEFAULT_STORE_COMMISSION_BPS } from "@/core/sources";
import { checkKeys, financialReport, salesSummary, type AppleKeys } from "./api";
import { buildMonth, compactSummary, isReportFile, readReport, StoreMonth } from "./reports";
import { normalizeStoreMonth } from "./normalize";

const KEY = "apple_app_store";
const LABEL = "Apple";
/** Apple pays within 45 days of the fiscal month's end, usually about a month after. */
const DEPOSIT_GUESS_DAYS = 33;
/** A month still has no report this long after it ends: it had no sales. */
const NO_REPORT_AFTER_DAYS = 45;
/**
 * Days after a calendar month ends before asking for it. The sales summary
 * comes out five days after, and Apple's fiscal month can end that much later
 * than the calendar's. Asking sooner could record a month without its summary.
 */
const SETTLE_DAYS = 5;
const MONTHS_PER_SYNC = 14;
const MAX_WAITING_BYTES = 4 * 1024 * 1024;

const Answers = z.object({
  commissionBps: z.number().int().min(0).max(5000),
  depositOn: z.iso.date(),
});

const Month = z.string().regex(/^\d{4}-\d{2}$/);
const FeedSettings = z.object({
  commissionBps: z.number().int().min(0).max(5000).default(DEFAULT_STORE_COMMISSION_BPS),
  currency: z.string().regex(/^[A-Z]{3}$/),
  startMonth: Month,
});
/**
 * The last month asked for. Cursors without `fiscal` are from before the feed
 * asked for Apple's fiscal periods, when each request got the month three
 * months earlier, so their real place is three months back.
 */
const Cursor = z.object({ through: Month, fiscal: z.literal(true).optional() });
const OLD_CURSOR_MONTHS_AHEAD = 3;
const Keys = z.object({ issuerId: z.string(), keyId: z.string(), privateKey: z.string(), vendorNumber: z.string() });

/**
 * A month the feed downloaded that has sales in other currencies. It waits
 * for the payments file, which has the exchange rates; bringing that in on
 * the Store reports page records the month (resolvedBy) from these files.
 */
export const WaitingMonth = z.object({
  version: z.literal(1),
  waitingFor: z.string(),
  label: z.string(),
  periodStart: z.iso.date(),
  periodEnd: z.iso.date(),
  currencies: z.array(z.string()),
  resolvedBy: z.string(),
  files: z.array(z.object({ name: z.string(), text: z.string() })).min(1),
});
export type WaitingMonth = z.infer<typeof WaitingMonth>;

const monthOf = (d: DateTime) => d.toFormat("yyyy-MM");
const parseMonth = (m: string) => DateTime.fromFormat(m, "yyyy-MM", { zone: "utc" });
/** The latest month whose reports can be asked for. */
const lastClosedMonth = (today: DateTime) => monthOf(today.minus({ days: SETTLE_DAYS }).minus({ months: 1 }));

export interface AppleDeps {
  fetch: typeof fetch;
  now?: () => Date;
}

export function createAppleAdapter(deps: AppleDeps): Adapter {
  const now = deps.now ?? (() => new Date());

  /** The event for one downloaded month, or null when the report has no rows. */
  function eventFor(text: string, month: string, s: z.infer<typeof FeedSettings>, summary: string | null): RawEventInput | null {
    const file: UploadedFile = { name: `${month} all regions.txt`, text };
    // Which app each in-app purchase belongs to, kept with the month.
    const apps = summary ? compactSummary(summary) : "";
    const extra: UploadedFile[] = apps ? [{ name: `${month} sales summary.txt`, text: apps }] : [];
    if (!isReportFile(text)) throw new Error(`The App Store's report for ${month} wasn't in the expected format.`);
    const rows = readReport(file);
    if (rows.length === 0) return null;
    const end = rows[0]!.end;
    const resolvedBy = `month:${end}`;
    const foreign = [...new Set(rows.map((r) => r.partnerCurrency))].filter((c) => c !== s.currency).sort();
    if (foreign.length === 0) {
      const depositOn = DateTime.fromISO(end, { zone: "utc" }).plus({ days: DEPOSIT_GUESS_DAYS }).toISODate()!;
      const payload = buildMonth([file, ...extra], { businessCurrency: s.currency, commissionBps: s.commissionBps, depositOn, depositEstimated: true });
      return { source: KEY, externalId: resolvedBy, payload, skipIfStored: [resolvedBy] };
    }
    if (text.length > MAX_WAITING_BYTES) throw new Error(`The App Store's report for ${month} is too large to keep. Bring that month in by hand.`);
    const start = rows.reduce((a, r) => (r.start < a ? r.start : a), rows[0]!.start);
    const payload: WaitingMonth = {
      version: 1,
      waitingFor: `Sales in ${foreign.join(", ")} need the payments file, which has the exchange rates ${LABEL} used.`,
      label: `Month ending ${DateTime.fromISO(end).toFormat("LLL d, yyyy")}`,
      periodStart: start, periodEnd: end, currencies: foreign, resolvedBy, files: [file, ...extra],
    };
    return { source: KEY, externalId: `report:${end}`, payload, skipIfStored: [resolvedBy, `report:${end}`] };
  }

  return {
    key: KEY,
    displayName: "Apple App Store",
    docsPage: "app-store",
    capabilities: ["payments", "refunds", "fees", "payouts"],
    setup: {
      kind: "app_store",
      description: "Connect a team API key and each month's financial report downloads by itself, or bring in the monthly files.",
      requiredEnv: [],
      keyFields: [
        { name: "issuerId", label: "Issuer ID", hint: "In App Store Connect, open Users and Access, then Integrations, then App Store Connect API. The issuer ID is at the top of Team Keys." },
        { name: "keyId", label: "Key ID", hint: "Make a team key with the Finance role (Admin works too). Its key ID is shown next to its name." },
        { name: "privateKey", label: "Private key", hint: "Download the key's .p8 file (Apple lets you download it once), open it in a text editor and paste all of it.", secret: true, multiline: true },
        { name: "vendorNumber", label: "Vendor number", hint: "Shown at the top of Payments and Financial Reports." },
      ],
    },
    storeReports: {
      description: "Import each month's financial reports and payments file from App Store Connect.",
      howToDownload:
        "In App Store Connect, open Payments and Financial Reports. Pick the month, download the financial reports for all regions (a .txt file per region, or one file), " +
        "then use Download on the payments page to get financial_report.csv. Bring them in together, one month at a time. " +
        "To put in-app purchases under their app, add the month's Summary Sales Report from Sales and Trends, Reports.",
      fileTypes: [".txt", ".csv", ".gz", ".zip"],
    },

    async connect() {
      throw new AdapterInputError("The App Store connects with an API key. Enter the key on Money sources.");
    },

    async connectWithKeys(values: Record<string, string>, business: BusinessContext) {
      const keys = checkKeys(values);
      const today = DateTime.fromJSDate(now(), { zone: "utc" });
      // A test call: any answer but a refusal means the key works.
      await financialReport(deps.fetch, keys, lastClosedMonth(today), now());
      return {
        credentials: keys,
        externalAccountRef: `vendor:${keys.vendorNumber}`,
        displayName: "Apple App Store",
        settings: { currency: business.currency, startMonth: monthOf(today.minus({ months: 12 })) },
      };
    },

    async sync(connection: Connection, cursor: unknown) {
      const keys = Keys.safeParse(connection.credentials);
      if (!keys.success) throw new AdapterInputError("This connection has no key. Connect it again.");
      const s = FeedSettings.parse(connection.settings);
      const today = DateTime.fromJSDate(now(), { zone: "utc" });
      const lastClosed = lastClosedMonth(today);
      const c = Cursor.safeParse(cursor);
      let through = !c.success ? monthOf(parseMonth(s.startMonth).minus({ months: 1 }))
        : c.data.fiscal ? c.data.through
        // A month brought in by hand meanwhile isn't added twice (skipIfStored).
        : monthOf(parseMonth(c.data.through).minus({ months: OLD_CURSOR_MONTHS_AHEAD }));
      const events: RawEventInput[] = [];
      for (let i = 0; i < MONTHS_PER_SYNC; i++) {
        const month = monthOf(parseMonth(through).plus({ months: 1 }));
        if (month > lastClosed) break;
        const text = await financialReport(deps.fetch, keys.data as AppleKeys, month, now());
        if (text === null) {
          // Not out yet: try again tomorrow. Long past: that month had no sales.
          if (today < parseMonth(month).endOf("month").plus({ days: NO_REPORT_AFTER_DAYS })) break;
        } else {
          const e = eventFor(text, month, s, await salesSummary(deps.fetch, keys.data as AppleKeys, month, now()));
          if (e) events.push(e);
        }
        through = month;
      }
      return { events, nextCursor: { through, fiscal: true } };
    },

    async disconnect() {
      // The key lives at the store; the owner revokes it there. The stored copy is deleted.
    },

    async parseFiles(files: UploadedFile[], connection: Connection, business: BusinessContext): Promise<RawEventInput[]> {
      const a = Answers.safeParse(connection.settings);
      if (!a.success) throw new AdapterInputError("Choose the commission rate and the date the deposit reached your bank.");
      const month = buildMonth(files, { businessCurrency: business.currency, ...a.data });
      return [{ source: KEY, externalId: `month:${month.periodEnd}`, payload: month }];
    },

    normalize(raw: RawEvent) {
      if (WaitingMonth.safeParse(raw.payload).success) return [];
      const parsed = StoreMonth.safeParse(raw.payload);
      if (!parsed.success) throw new AdapterInputError("This store month couldn't be read", z.treeifyError(parsed.error));
      return normalizeStoreMonth(parsed.data, LABEL);
    },
  };
}

export const appleAdapter = createAppleAdapter({ fetch: (...a) => fetch(...a) });
