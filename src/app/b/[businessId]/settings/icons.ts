import { Bell, BookOpen, Coins, CreditCard, Database, FileText, KeyRound, Palette, Sparkles, Store, Tags, Users, type LucideIcon } from "lucide-react";

/** One icon and tint per settings screen, so the lists can be scanned without reading. */
export const SETTINGS_ICONS: Record<string, { icon: LucideIcon; tint: string }> = {
  business: { icon: Store, tint: "blue" },
  sources: { icon: Coins, tint: "green" },
  tax: { icon: FileText, tint: "amber" },
  categories: { icon: Tags, tint: "violet" },
  billing: { icon: CreditCard, tint: "green" },
  members: { icon: Users, tint: "slate" },
  data: { icon: Database, tint: "blue" },
  signin: { icon: KeyRound, tint: "slate" },
  appearance: { icon: Palette, tint: "gold" },
  notifications: { icon: Bell, tint: "red" },
  ai: { icon: Sparkles, tint: "blue" },
  help: { icon: BookOpen, tint: "green" },
};
export const FALLBACK_ICON = { icon: Sparkles, tint: "slate" };
