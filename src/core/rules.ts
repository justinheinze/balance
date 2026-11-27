// Categorization rules: "money out whose description contains LINEN goes to
// Laundry and linens". Rules are data per business, checked in priority
// order (lowest number first); the first match wins. A rule only suggests,
// unless the owner turned on auto_apply, in which case a sync turns a
// matching money-out bank line into an expense on its own.
//
// Matching is pure so it can be tested without a database.

import { z } from "zod";

export const RuleConditions = z
  .strictObject({
    applies_to: z.literal("bank_transaction"),
    description_contains: z.string().trim().min(2).max(80),
    direction: z.enum(["in", "out"]).default("out"),
    amount_min_minor: z.number().int().positive().optional(),
    amount_max_minor: z.number().int().positive().optional(),
    account_id: z.uuid().optional(),
  })
  .refine((c) => !c.amount_min_minor || !c.amount_max_minor || c.amount_min_minor <= c.amount_max_minor, {
    message: "the smallest amount must not be more than the largest",
  });
export type RuleConditions = z.infer<typeof RuleConditions>;

export interface Rule {
  id: string;
  name: string;
  priority: number;
  conditions: RuleConditions;
  categoryId: string;
  vendorPartyId: string | null;
  autoApply: boolean;
}

export interface RuleTarget {
  description: string;
  amountMinor: number; // signed: + money in, - money out
  accountId: string;
}

/** Upper-case, single-spaced, so "Linen Co." and "LINEN  CO" compare equal. */
export function normalizeText(s: string): string {
  return s.toUpperCase().replace(/[^A-Z0-9&]+/g, " ").trim();
}

export function ruleMatches(c: RuleConditions, t: RuleTarget): boolean {
  if (c.direction === "out" ? t.amountMinor >= 0 : t.amountMinor <= 0) return false;
  const amount = Math.abs(t.amountMinor);
  if (c.amount_min_minor !== undefined && amount < c.amount_min_minor) return false;
  if (c.amount_max_minor !== undefined && amount > c.amount_max_minor) return false;
  if (c.account_id && c.account_id !== t.accountId) return false;
  const needle = normalizeText(c.description_contains);
  return needle.length > 0 && ` ${normalizeText(t.description)} `.includes(needle);
}

/** The first matching rule by priority, then by name for a stable order. */
export function firstMatch(rules: Rule[], t: RuleTarget): Rule | null {
  const sorted = [...rules].sort((a, b) => a.priority - b.priority || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  return sorted.find((r) => ruleMatches(r.conditions, t)) ?? null;
}

/**
 * A starting phrase for a new rule, taken from a bank description: the first
 * two words that are not noise like "POS", "DEBIT" or a store number.
 */
const NOISE = new Set([
  "POS", "DEBIT", "CREDIT", "PURCHASE", "CARD", "ACH", "ONLINE", "PAYMENT", "RECURRING", "CHECKCARD", "VISA", "MC",
  "WITHDRAWAL", "DEPOSIT", "TRANSFER", "PPD", "WEB", "ID", "REF", "INC", "LLC", "CO", "THE", "SQ", "TST", "X",
]);
export function suggestPhrase(description: string): string {
  const words = normalizeText(description)
    .split(" ")
    .filter((w) => w.length > 1 && !NOISE.has(w) && !/\d/.test(w));
  return words.slice(0, 2).join(" ");
}

/** A readable vendor name from a bank description ("LINEN SUPPLY" becomes "Linen Supply"). */
export function suggestVendorName(description: string): string {
  const words = normalizeText(description)
    .split(" ")
    .filter((w) => w.length > 1 && !NOISE.has(w) && !/\d/.test(w))
    .slice(0, 3);
  if (words.length === 0) return "Unknown vendor";
  return words.join(" ").toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase()).slice(0, 120);
}

export function rowToRule(r: {
  id: string; name: string; priority: number; conditions: unknown; category_id: string;
  vendor_party_id: string | null; auto_apply: boolean;
}): Rule | null {
  const c = RuleConditions.safeParse(r.conditions);
  if (!c.success) return null; // a rule saved in an older shape is skipped, not fatal
  return {
    id: r.id, name: r.name, priority: r.priority, conditions: c.data, categoryId: r.category_id,
    vendorPartyId: r.vendor_party_id, autoApply: r.auto_apply,
  };
}
