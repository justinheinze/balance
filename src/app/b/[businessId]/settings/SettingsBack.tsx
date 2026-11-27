"use client";
import { usePathname } from "next/navigation";
import { BackLink } from "@/components/ui";

/** "Settings" back link on each settings screen, but not on the hub itself. */
export function SettingsBack({ href }: { href: string }) {
  return usePathname() === href ? null : <BackLink href={href}>Settings</BackLink>;
}
