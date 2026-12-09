import { describe, expect, it } from "vitest";
import type { InboxItem } from "./inbox";
import { firstToAnswer, needsLine, questionFor } from "./needs-you";

const money = (minor: number) => `$${(minor / 100).toFixed(2)}`;
const match = (type: "deposit" | "expense", label: string, amountMinor: number): InboxItem => ({
  kind: "match_suggestion", id: "m1", title: "Confirm this", detail: "", when: "2026-12-08", amountMinor, target: { type, id: "t1", label },
});
const out: InboxItem = {
  kind: "money_out", id: "o1", title: "What was this spending?", detail: "", when: "2026-12-04", amountMinor: -1425, accountId: "a1",
  suggestion: null, aiSuggestion: null, phrase: "CORNER CAFE", vendorName: "Corner Cafe",
};

describe("needsLine", () => {
  it("writes small counts as words", () => {
    expect(needsLine(1)).toBe("One thing needs you.");
    expect(needsLine(2)).toBe("Two things need you.");
    expect(needsLine(11)).toBe("Eleven things need you.");
  });
  it("writes counts past twelve as figures", () => {
    expect(needsLine(13)).toBe("13 things need you.");
    expect(needsLine(100)).toBe("100 things need you.");
  });
});

describe("firstToAnswer", () => {
  it("offers a match before spending to sort, whatever order they arrive in", () => {
    expect(firstToAnswer([out, match("expense", "Corner Cafe on Nov 4", -7299)])?.id).toBe("m1");
  });
  it("puts a broken connection first", () => {
    const conn: InboxItem = { kind: "connection_problem", id: "c1", title: "Reconnect the card reader", detail: "" };
    expect(firstToAnswer([out, conn])?.id).toBe("c1");
  });
  it("returns null for an empty inbox", () => {
    expect(firstToAnswer([])).toBeNull();
  });
});

describe("questionFor", () => {
  it("asks whether a bank line is the expense", () => {
    expect(questionFor(match("expense", "Corner Cafe on Nov 4", -7299), money)).toBe("Is this $72.99 the expense for Corner Cafe on Nov 4?");
  });
  it("asks whether a bank line is the deposit", () => {
    expect(questionFor(match("deposit", "Deposit po-1 on Dec 9", 148526), money)).toBe("Is this $1485.26 the deposit po-1 on Dec 9?");
  });
  it("asks what spending was, and copes with no vendor name", () => {
    expect(questionFor(out, money)).toBe("What was the $14.25 at Corner Cafe?");
    expect(questionFor({ ...out, vendorName: "" } as InboxItem, money)).toBe("What was the $14.25 at this vendor?");
  });
  it("falls back to the item's own title", () => {
    expect(questionFor({ kind: "connection_problem", id: "c1", title: "Reconnect the card reader", detail: "" }, money)).toBe("Reconnect the card reader");
  });
});
