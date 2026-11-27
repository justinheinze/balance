import { can, type Role } from "@/core/roles";

export interface SettingsSection { key: string; href: string; title: string; description: string }

/** Every settings screen this role can open, in the order the Settings hub lists them. */
export function settingsSections(base: string, role: Role): SettingsSection[] {
  const s = `${base}/settings`;
  return [
    ...(can(role, "viewReports") ? [
      { key: "sources", href: `${s}/sources`, title: "Money sources", description: "Where payments, deposits and bank lines come from, and the connections that bring them in." },
      { key: "tax", href: `${s}/tax`, title: "Tax settings", description: "How the business is set up for tax, sales tax rates, and the questions for your preparer." },
      { key: "categories", href: `${s}/categories`, title: "Categories", description: "Income and expense categories, and the tax line each one goes to." },
    ] : []),
    ...(can(role, "manageMembers") ? [{ key: "members", href: `${s}/members`, title: "Members", description: "Who can sign in to this business and what each person can do." }] : []),
    ...(can(role, "viewAssistance") ? [{ key: "assistance", href: `${s}/assistance`, title: "Assistance", description: "Helpers that read receipts and suggest categories. Nothing lands until a person accepts it." }] : []),
    ...(can(role, "connectAssistants") ? [{ key: "assistants", href: `${s}/assistants`, title: "Connected assistants", description: "Let an AI assistant work on your books through a connection you control." }] : []),
  ];
}
