import { describe, expect, it } from "vitest";
import { checkEdit, flatMapping, FormatError, reimportRisk } from "./import-formats";

const payments = (cols: Record<string, unknown>) => ({ target: "payments", dateFormat: "MM/DD/YYYY", columns: cols });
const bank = (cols: Record<string, unknown>) => ({
  target: "bank_transactions", dateFormat: "MM/DD/YYYY", accountId: "00000000-0000-4000-8000-000000000001", columns: cols,
});

describe("editing a saved CSV format", () => {
  it("flattens line columns the way the import screen edits them", () => {
    expect(flatMapping({ date: "Date", lines: { service: "Service", tip: "Tip" } })).toEqual({ date: "Date", "lines.service": "Service", "lines.tip": "Tip" });
  });

  it("allows renaming a column the file now calls something else", () => {
    const { prev, next } = checkEdit(payments({ id: "Txn", date: "Date", lines: { service: "Svc" } }), payments({ id: "Txn", date: "Date", lines: { service: "Service" } }));
    expect(reimportRisk(prev, next)).toBeNull();
  });

  it("warns when the transaction id column changes", () => {
    const { prev, next } = checkEdit(payments({ id: "Txn", date: "Date", lines: { service: "Svc" } }), payments({ id: "Receipt", date: "Date", lines: { service: "Svc" } }));
    expect(reimportRisk(prev, next)).toMatch(/Transaction ID/);
  });

  it("warns when rows without an id would be recognized differently", () => {
    const { prev, next } = checkEdit(
      bank({ date: "Date", description: "Memo", amount: "Amount" }),
      bank({ date: "Posted", description: "Memo", amount: "Amount" }),
    );
    expect(reimportRisk(prev, next)).toMatch(/dates and amounts/);
  });

  it("doesn't warn about a description column change on an id-less statement", () => {
    const { prev, next } = checkEdit(bank({ date: "Date", description: "Memo", amount: "Amount" }), bank({ date: "Date", description: "Payee", amount: "Amount" }));
    expect(reimportRisk(prev, next)).toBeNull();
  });

  it("refuses to change the kind of file or drop a required column", () => {
    expect(() => checkEdit(payments({ date: "Date", lines: { service: "Svc" } }), bank({ date: "Date", description: "M", amount: "A" }))).toThrow(FormatError);
    expect(() => checkEdit(payments({ date: "Date", lines: { service: "Svc" } }), payments({ lines: { service: "Svc" } }))).toThrow(/required/);
  });
});
