"use client";
import { usePathname } from "next/navigation";
import { BackLink } from "@/components/ui";

/** "Settings" back link on each settings screen, but not on the hub itself. Screens inside AI go back to AI. */
export function SettingsBack({ href }: { href: string }) {
  const path = usePathname();
  if (path === href) return null;
  if (path.startsWith(`${href}/ai/`)) return <BackLink href={`${href}/ai`}>AI</BackLink>;
  return <BackLink href={href}>Settings</BackLink>;
}
