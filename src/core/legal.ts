// The terms and privacy pages of a hosted copy. They are written once, in
// plain language, and filled in with who runs the copy (LEGAL_OPERATOR_NAME,
// LEGAL_CONTACT_EMAIL, and optionally LEGAL_GOVERNING_LAW and
// LEGAL_EFFECTIVE_DATE). A copy with no operator named publishes neither:
// someone keeping their own books on their own server needs no terms with themselves.
//
// The wording is a starting point, not legal advice. Whoever runs a copy
// for paying customers should have a lawyer read both pages.

export interface LegalConfig {
  /** Who runs this copy: a person or a company. */
  operator: string;
  contact: string;
  /** Whose law governs the terms, as it should read after "the laws of". */
  law: string | null;
  /** When these terms took effect, as it should be shown. */
  effective: string | null;
}

export function legalConfig(env: Record<string, string | undefined> = process.env): LegalConfig | null {
  const operator = env.LEGAL_OPERATOR_NAME?.trim();
  const contact = env.LEGAL_CONTACT_EMAIL?.trim();
  if (!operator || !contact || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(contact)) return null;
  return { operator, contact, law: env.LEGAL_GOVERNING_LAW?.trim() || null, effective: env.LEGAL_EFFECTIVE_DATE?.trim() || null };
}
