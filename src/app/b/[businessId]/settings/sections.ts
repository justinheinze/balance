import { can, type Role } from "@/core/roles";

export interface SettingsSection { key: string; href: string; title: string; description: string }

/** Every settings screen this role can open, in the order the Settings hub lists them. */
export function settingsSections(base: string, role: Role): SettingsSection[] {
  const s = `${base}/settings`;
  return [
    ...(can(role, "viewReports") ? [
      { key: "business", href: `${s}/business`, title: "About the business", description: "What the business does, who does the work and what you sell. The menu follows these answers." },
      { key: "sources", href: `${s}/sources`, title: "Money sources", description: "Where payments, deposits and bank lines come from, and the connections that bring them in." },
      { key: "tax", href: `${s}/tax`, title: "Tax settings", description: "How the business is set up for tax, sales tax rates, and the questions for your preparer." },
      { key: "categories", href: `${s}/categories`, title: "Categories", description: "Income and expense categories, and the tax line each one goes to." },
    ] : []),
    ...(can(role, "manageMembers") ? [{ key: "members", href: `${s}/members`, title: "Members", description: "Who can sign in to this business and what each person can do." }] : []),
    { key: "signin", href: `${s}/signin`, title: "Sign-in and passkeys", description: "Sign in with Face ID, Touch ID or Windows Hello instead of waiting for an email." },
    { key: "appearance", href: `${s}/appearance`, title: "Appearance", description: "Light, dark, or whatever your device is set to." },
    { key: "notifications", href: `${s}/notifications`, title: "Notifications", description: "A note on your phone or computer when the Inbox has something new or a year-end package is ready." },
    ...(can(role, "viewAssistance") || can(role, "connectAssistants") ? [{ key: "ai", href: `${s}/ai`, title: "AI (optional)", description: "Helpers, your own AI keys, and connecting an AI assistant. All of it is off unless you turn it on." }] : []),
  ];
}
