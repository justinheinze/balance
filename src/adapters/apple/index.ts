// App store adapter (Apple App Store): one fiscal month at a time, from the
// month's financial reports and payments file, uploaded together.
//
// parseFiles() reads the files into one raw event per month (see reports.ts),
// keyed by the month's last day, so bringing the same month in twice adds
// nothing. normalize() turns it into a payment per product, its returns, the
// store's commission and the tax it kept, and the deposit (normalize.ts).
// The automatic feed (App Store Connect API, a team key) comes later.

import { z } from "zod";
import type { Adapter, Connection, RawEvent, RawEventInput, UploadedFile, BusinessContext } from "@/core/adapter";
import { AdapterInputError } from "@/core/adapter";
import { buildMonth, StoreMonth } from "./reports";
import { normalizeStoreMonth } from "./normalize";

const KEY = "apple_app_store";
const LABEL = "Apple";

const Answers = z.object({
  commissionBps: z.number().int().min(0).max(5000),
  depositOn: z.iso.date(),
});

export const appleAdapter: Adapter = {
  key: KEY,
  displayName: "Apple App Store",
  capabilities: ["payments", "refunds", "fees", "payouts"],
  storeReports: {
    description: "Import each month's financial reports and payments file from App Store Connect.",
    howToDownload:
      "In App Store Connect, open Payments and Financial Reports. Pick the month, download the financial reports for all regions (a .txt file per region, or one file), " +
      "then use Download on the payments page to get financial_report.csv. Bring them in together, one month at a time.",
    fileTypes: [".txt", ".csv", ".gz", ".zip"],
  },

  async connect() {
    throw new AdapterInputError("The App Store can't be connected yet. Import its monthly reports instead.");
  },
  async sync(_connection: Connection, cursor: unknown) {
    return { events: [], nextCursor: cursor };
  },
  async disconnect() {},

  async parseFiles(files: UploadedFile[], connection: Connection, business: BusinessContext): Promise<RawEventInput[]> {
    const a = Answers.safeParse(connection.settings);
    if (!a.success) throw new AdapterInputError("Choose the commission rate and the date the deposit reached your bank.");
    const month = buildMonth(files, { businessCurrency: business.currency, ...a.data });
    return [{ source: KEY, externalId: `month:${month.periodEnd}`, payload: month }];
  },

  normalize(raw: RawEvent) {
    const parsed = StoreMonth.safeParse(raw.payload);
    if (!parsed.success) throw new AdapterInputError("This store month couldn't be read", z.treeifyError(parsed.error));
    return normalizeStoreMonth(parsed.data, LABEL);
  },
};
