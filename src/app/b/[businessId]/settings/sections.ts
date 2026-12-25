import { docsUrl } from "@/core/docs";
import { can, type Role } from "@/core/roles";

/** Where a screen sits on the Settings hub: grouped the way people look for them. */
export type SettingsGroup = "business" | "people" | "device" | "optional" | "help";
export const SETTINGS_GROUP_LABELS: Record<SettingsGroup, string> = {
  business: "Your business",
  people: "People and sign-in",
  device: "This device",
  optional: "Optional",
  help: "Help",
};

/** external: a page outside two pans (the docs site), opened in a new tab. */
export interface SettingsSection { key: string; href: string; title: string; description: string; group: SettingsGroup; external?: boolean }

/** Every settings screen this role can open, in the order the Settings hub lists them. */
export function settingsSections(base: string, role: Role, more: { owner?: boolean; billing?: boolean } = {}): SettingsSection[] {
  const s = `${base}/settings`;
  return [
    ...(can(role, "viewReports") ? [
      { key: "business", group: "business" as const, href: `${s}/business`, title: "About the business", description: "What the business does, who does the work and what you sell. The menu follows these answers." },
      { key: "sources", group: "business" as const, href: `${s}/sources`, title: "Money sources", description: "Where payments, deposits and bank lines come from, and the connections that bring them in." },
      { key: "tax", group: "business" as const, href: `${s}/tax`, title: "Tax settings", description: "How the business is set up for tax, sales tax rates, and the questions for your preparer." },
      { key: "categories", group: "business" as const, href: `${s}/categories`, title: "Categories", description: "Income and expense categories, and the tax line each one goes to." },
    ] : []),
    // Billing is offered by what the person is, not by what they can do right now: an owner
    // of a business that is read-only until it's paid for still has to be able to pay for it.
    ...(more.billing && more.owner ? [{ key: "billing", group: "business" as const, href: `${s}/billing`, title: "Billing", description: "Your free trial or subscription, the card on file, and what the business has used this month." }] : []),
    ...(can(role, "manageMembers") ? [{ key: "members", group: "people" as const, href: `${s}/members`, title: "Members", description: "Who can sign in to this business and what each person can do." }] : []),
    { key: "signin", group: "people" as const, href: `${s}/signin`, title: "Sign-in and passkeys", description: "Sign in with Face ID, Touch ID or Windows Hello instead of waiting for an email." },
    { key: "data", group: "people" as const, href: `${s}/data`, title: "Your data", description: "Download the books, sign out everywhere, delete this business or delete your account." },
    { key: "appearance", group: "device" as const, href: `${s}/appearance`, title: "Appearance", description: "Light, dark, or whatever your device is set to." },
    { key: "notifications", group: "device" as const, href: `${s}/notifications`, title: "Notifications", description: "A note on your phone or computer when the Inbox has something new or a year-end package is ready." },
    ...(can(role, "viewAssistance") || can(role, "connectAssistants") ? [{ key: "ai", group: "optional" as const, href: `${s}/ai`, title: "AI (optional)", description: "Helpers, your own AI keys, and connecting an AI assistant. All of it is off unless you turn it on." }] : []),
    { key: "help", group: "help" as const, href: docsUrl(), title: "Help and docs", description: "Guides for setting up and using two pans, and how each money source works.", external: true },
  ];
}
