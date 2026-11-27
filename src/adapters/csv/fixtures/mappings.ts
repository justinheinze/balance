// Column mappings for the fixture files, as the column mapper UI would save them.
import type { CsvMapping } from "../mapping";

export const paymentsMapping: CsvMapping = {
  target: "payments",
  dateFormat: "MM/DD/YYYY",
  decimalSeparator: ".",
  columns: {
    id: "Transaction ID",
    date: "Date",
    time: "Time",
    client: "Customer",
    lines: {
      service: "Service Amount",
      product: "Product Amount",
      tip: "Tip",
      sales_tax: "Sales Tax",
      discount: "Discount",
    },
    gross: "Total Collected",
    fee: "Processing Fee",
    tender: "Payment Method",
    cardLastFour: "Card Last 4",
    payoutId: "Deposit ID",
  },
  tenderValues: { Card: "card", Cash: "cash", "Gift Card": "gift_card" },
  defaultTender: "card",
};

export const payoutsMapping: CsvMapping = {
  target: "payouts",
  dateFormat: "MM/DD/YYYY",
  decimalSeparator: ".",
  columns: { id: "Deposit ID", date: "Deposit Date", gross: "Gross", fees: "Fees", refunds: "Refunds", net: "Net" },
};

export function bankMapping(accountId: string): CsvMapping {
  return {
    target: "bank_transactions",
    dateFormat: "YYYY-MM-DD",
    decimalSeparator: ".",
    accountId,
    columns: { date: "Posted Date", description: "Description", debit: "Debit", credit: "Credit" },
  };
}
