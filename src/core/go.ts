import type { Ability } from "./roles";

/** Where each installed-app shortcut (/go/<action>) leads inside a business, and who may go there. */
export const GO_TARGETS: Record<string, { path: string; ability: Ability }> = {
  payment: { path: "/payments/new", ability: "recordPayment" },
  expense: { path: "/expenses/new", ability: "recordExpense" },
  inbox: { path: "/inbox", ability: "reviewInbox" },
};
