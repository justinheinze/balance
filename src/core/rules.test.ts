import { describe, expect, it } from "vitest";
import { firstMatch, RuleConditions, ruleMatches, suggestPhrase, suggestVendorName, type Rule } from "./rules";

const rule = (id: string, phrase: string, priority = 100, extra: object = {}): Rule => ({
  id, name: id, priority, categoryId: `cat-${id}`, vendorPartyId: null, autoApply: false,
  conditions: RuleConditions.parse({ applies_to: "bank_transaction", description_contains: phrase, ...extra }),
});
const line = (description: string, amountMinor = -8400, accountId = "acct-1") => ({ description, amountMinor, accountId });

describe("categorization rules", () => {
  it("matches on words, ignoring case and punctuation", () => {
    expect(ruleMatches(rule("a", "fresh linen").conditions, line("POS FRESH-LINEN CO."))).toBe(true);
    expect(ruleMatches(rule("a", "linen").conditions, line("LINENS PLUS"))).toBe(true);
    expect(ruleMatches(rule("a", "linen").conditions, line("OAK PROPERTIES"))).toBe(false);
  });

  it("only matches the direction it's for, and respects amount and account limits", () => {
    const c = rule("a", "linen", 100, { amount_max_minor: 10000, account_id: "00000000-0000-4000-8000-000000000001" }).conditions;
    expect(ruleMatches(c, line("FRESH LINEN", 8400, "00000000-0000-4000-8000-000000000001"))).toBe(false); // money in
    expect(ruleMatches(c, line("FRESH LINEN", -12000, "00000000-0000-4000-8000-000000000001"))).toBe(false); // too big
    expect(ruleMatches(c, line("FRESH LINEN", -8400, "00000000-0000-4000-8000-000000000002"))).toBe(false); // other account
    expect(ruleMatches(c, line("FRESH LINEN", -8400, "00000000-0000-4000-8000-000000000001"))).toBe(true);
  });

  it("the lowest priority number wins, then name", () => {
    const rules = [rule("b", "linen", 100), rule("a", "fresh linen", 50), rule("c", "linen", 100)];
    expect(firstMatch(rules, line("FRESH LINEN CO"))?.id).toBe("a");
    expect(firstMatch(rules.slice(0, 1).concat(rules.slice(2)), line("FRESH LINEN CO"))?.id).toBe("b");
    expect(firstMatch(rules, line("RENT"))).toBeNull();
  });

  it("suggests a phrase and vendor name from a bank description", () => {
    expect(suggestPhrase("POS DEBIT FRESH LINEN CO 555-0100")).toBe("FRESH LINEN");
    expect(suggestVendorName("RENT PAYMENT OAK PROPERTIES")).toBe("Rent Oak Properties");
    expect(suggestVendorName("1234")).toBe("Unknown vendor");
  });

  it("refuses a rule with a one-letter phrase", () => {
    expect(RuleConditions.safeParse({ applies_to: "bank_transaction", description_contains: "a" }).success).toBe(false);
  });
});
