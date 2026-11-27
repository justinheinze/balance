// The fields a CSV import can map, per kind of file. Shared by the import
// screen (which guesses from column names) and the column helper.

export type Target = "payments" | "payouts" | "bank_transactions";
export interface Field { key: string; label: string; required?: boolean; hint?: string; guess: RegExp; only?: "giftCards" | "packages" | "retail" | "salesTax" }

export const TARGETS: Record<Target, string> = {
  payments: "Payments from clients",
  payouts: "Deposits from a card processor",
  bank_transactions: "A bank or card statement",
};

export const FIELDS: Record<Target, Field[]> = {
  payments: [
    { key: "date", label: "Date", required: true, guess: /date/ },
    { key: "time", label: "Time", guess: /time/ },
    { key: "client", label: "Client name", guess: /client|customer|name/ },
    { key: "lines.service", label: "Service amount", guess: /service|treatment|appointment/ },
    { key: "lines.product", label: "Product amount", guess: /product|retail|item/, only: "retail" },
    { key: "lines.tip", label: "Tip", guess: /tip|gratuity/ },
    { key: "lines.sales_tax", label: "Sales tax", guess: /tax/, only: "salesTax" },
    { key: "lines.discount", label: "Discount", guess: /discount|promo/ },
    { key: "lines.gift_card_sale", label: "Gift card sold", guess: /gift.*(sale|sold)/, only: "giftCards" },
    { key: "lines.package_sale", label: "Package or membership sold", guess: /package|membership/, only: "packages" },
    { key: "gross", label: "Total collected", hint: "If chosen, each row's total is checked against the amounts above.", guess: /total|gross|collected/ },
    { key: "fee", label: "Processing fee", guess: /fee/ },
    { key: "tender", label: "Payment method", guess: /method|tender|payment type/ },
    { key: "cardLastFour", label: "Card last 4", guess: /last ?(4|four)/ },
    { key: "payoutId", label: "Deposit ID", hint: "Links each payment to the deposit it was paid out in.", guess: /deposit|payout|transfer/ },
    { key: "id", label: "Transaction ID", hint: "Recommended when the export has one.", guess: /\bid\b|reference|transaction (id|number)|receipt (id|number)/ },
  ],
  payouts: [
    { key: "id", label: "Deposit ID", required: true, guess: /\bid\b|reference/ },
    { key: "date", label: "Deposit date", required: true, guess: /date/ },
    { key: "gross", label: "Gross amount", required: true, guess: /gross|sales|total/ },
    { key: "fees", label: "Fees", required: true, guess: /fee/ },
    { key: "refunds", label: "Refunds", guess: /refund/ },
    { key: "net", label: "Net deposited", required: true, guess: /net|deposit(ed)? amount|amount/ },
  ],
  bank_transactions: [
    { key: "date", label: "Date", required: true, guess: /date/ },
    { key: "description", label: "Description", required: true, guess: /description|memo|payee|details/ },
    { key: "amount", label: "Amount (one column)", guess: /^amount$|amount/ },
    { key: "debit", label: "Money out (debit)", guess: /debit|withdrawal|money out/ },
    { key: "credit", label: "Money in (credit)", guess: /credit|deposit|money in/ },
    { key: "id", label: "Transaction ID", hint: "Recommended when the export has one.", guess: /\bid\b|reference/ },
  ],
};
