// Fair-use limits for a hosted copy: the few things that cost whoever hosts
// the app money or reputation each time a business uses them.
//
//   receipt reads     reading a receipt's text runs on the host's servers
//   invoice emails    sent from the host's own address, so a flood of them
//                     (or someone using a free trial to send junk) hurts
//                     every business's mail
//   stored receipts   the host pays for the file storage
//   connected feeds   bank and processor feeds are billed to the host per connection
//
// With billing off there are no limits unless the host sets some. With
// billing on, the defaults below apply and each can be changed or lifted:
// LIMIT_RECEIPT_READS, LIMIT_INVOICE_EMAILS, LIMIT_TRIAL_INVOICE_EMAILS,
// LIMIT_STORAGE_MB, LIMIT_CONNECTIONS. A whole number, or "none".
// AI helpers aren't here: each business brings its own AI key and sets its own cap (src/core/assistance.ts).

export interface Limits {
  /** Receipts read a month. */
  receiptReads: number | null;
  /** Invoices and reminders emailed a month. */
  invoiceEmails: number | null;
  /** The same, while the business is still in its free trial. */
  trialInvoiceEmails: number | null;
  /** Megabytes of receipts kept. */
  storageMb: number | null;
  /** Bank and processor feeds connected at once. */
  connections: number | null;
}

export const NO_LIMITS: Limits = { receiptReads: null, invoiceEmails: null, trialInvoiceEmails: null, storageMb: null, connections: null };
/** Generous for a small business's real use; in the way of abuse. */
export const BILLED_LIMITS: Limits = { receiptReads: 300, invoiceEmails: 200, trialInvoiceEmails: 25, storageMb: 2048, connections: 6 };

const NAMES: Record<keyof Limits, string> = {
  receiptReads: "LIMIT_RECEIPT_READS",
  invoiceEmails: "LIMIT_INVOICE_EMAILS",
  trialInvoiceEmails: "LIMIT_TRIAL_INVOICE_EMAILS",
  storageMb: "LIMIT_STORAGE_MB",
  connections: "LIMIT_CONNECTIONS",
};

/** The limits in force: the host's own where set, else the defaults for a billed copy, else none. */
export function limitsFrom(env: Record<string, string | undefined>, billed: boolean): Limits {
  const base = billed ? BILLED_LIMITS : NO_LIMITS;
  const out = { ...base };
  for (const key of Object.keys(NAMES) as (keyof Limits)[]) {
    const raw = env[NAMES[key]]?.trim().toLowerCase();
    if (!raw) continue;
    if (["none", "off", "unlimited"].includes(raw)) out[key] = null;
    else if (/^\d{1,9}$/.test(raw)) out[key] = Number(raw);
  }
  // A trial never gets more than a paying business.
  if (out.invoiceEmails !== null && (out.trialInvoiceEmails === null || out.trialInvoiceEmails > out.invoiceEmails)) out.trialInvoiceEmails = out.invoiceEmails;
  return out;
}

/** A limit was reached. The message is safe to show. */
export class LimitError extends Error {}

export const LIMIT_MESSAGES = {
  receiptReads: (cap: number) => `This business has read ${cap} receipts this month, which is the limit. Reading starts again on the 1st; you can still enter the amount yourself.`,
  invoiceEmails: (cap: number, trial: boolean) => trial
    ? `A business in its free trial can email ${cap} invoices a month, and this one has. Copy the invoice's link and send it yourself, or subscribe to send more.`
    : `This business has emailed ${cap} invoices this month, which is the limit. Copy the invoice's link and send it yourself; emailing starts again on the 1st.`,
  storage: (capMb: number) => `This business keeps up to ${sizeLabel(capMb * 1_048_576)} of receipts and is at that limit, so this one wasn't stored.`,
  connections: (cap: number) => `This business has ${cap} connected sources, which is the limit. Disconnect one you no longer use first.`,
} as const;

/** Megabytes with one decimal when small: "12.4 MB", "1.3 GB". */
export function sizeLabel(bytes: number): string {
  const mb = bytes / 1_048_576;
  if (mb >= 1024) return `${(mb / 1024).toFixed(1)} GB`;
  return `${mb >= 10 ? Math.round(mb) : Math.round(mb * 10) / 10} MB`;
}
