// What each role can do in the app. The database enforces the same rules
// with row-level security; this only decides what the UI offers.
export type Role = "owner" | "bookkeeper" | "staff" | "accountant";

const ABILITIES = {
  recordPayment: ["owner", "bookkeeper", "staff"],
  recordExpense: ["owner", "bookkeeper"],
  importCsv: ["owner", "bookkeeper"],
  viewReports: ["owner", "bookkeeper", "accountant"],
  editCategories: ["owner", "bookkeeper"],
  editTaxSettings: ["owner"],
  manageMembers: ["owner"],
  // Turn assistance helpers on or off, add or remove AI keys, set the monthly cap.
  manageAssistance: ["owner"],
  viewAssistance: ["owner", "bookkeeper"],
  /** Connect an assistant over MCP, as yourself. What it may record follows your role. */
  connectAssistants: ["owner", "bookkeeper", "accountant"],
  exportData: ["owner", "accountant"],
  manageConnections: ["owner"],
  syncConnections: ["owner", "bookkeeper"],
  reviewInbox: ["owner", "bookkeeper"],
  enterReportedTotals: ["owner", "bookkeeper"],
  /** Mark a session used from a client's package, at the front desk. */
  useSessions: ["owner", "bookkeeper", "staff"],
  /** Undo a session, correct a gift card or package balance, or record one as expired. */
  adjustBalances: ["owner", "bookkeeper"],
  /** Add practitioners, set how they're paid and whether a W-9 is on file, pay out tips. */
  managePayees: ["owner", "bookkeeper"],
  /** Make, send and void invoices, and record or match what's paid on them. */
  manageInvoices: ["owner", "bookkeeper"],
  /** Post a journal entry by hand (opening balances, adjustments) or void one. */
  postJournal: ["owner", "bookkeeper"],
} as const satisfies Record<string, readonly Role[]>;

export type Ability = keyof typeof ABILITIES;

export function can(role: Role, ability: Ability): boolean {
  return (ABILITIES[ability] as readonly Role[]).includes(role);
}

export const ROLE_LABELS: Record<Role, string> = {
  owner: "Owner",
  bookkeeper: "Bookkeeper",
  staff: "Front desk",
  accountant: "Accountant (read-only)",
};
