"use server";
import { after } from "next/server";
import { headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { LockError, setLock } from "@/core/books-lock";
import { can } from "@/core/roles";
import { requestPackage, retryPackage, sharePackage, unsharePackage } from "@/core/yearend/build";
import { ledger } from "@/lib/db";
import { requireMembership } from "@/lib/session";
import { runPackageBuild } from "@/lib/yearend";

async function exporter(businessId: string) {
  const m = await requireMembership(businessId);
  if (!can(m.role, "exportData")) throw new Error("Only an owner or accountant can do this");
  return m;
}

/** Queues a package and builds it after the response is sent. */
export async function buildYearEnd(businessId: string, form: FormData) {
  const m = await exporter(businessId);
  const year = Number(form.get("year"));
  if (!Number.isInteger(year) || year < 2000 || year > 2100) return;
  const id = await requestPackage(ledger, m.actor, year);
  after(() => runPackageBuild(m.actor, id));
  revalidatePath(`/b/${businessId}/export`);
}

export async function retryYearEnd(businessId: string, packageId: string) {
  const m = await exporter(businessId);
  if (await retryPackage(ledger, m.actor, packageId)) after(() => runPackageBuild(m.actor, packageId));
  revalidatePath(`/b/${businessId}/export`);
}

export interface ShareState { url?: string; expires?: string; error?: string }

/** A new 7-day link. The link is shown once; only its hash is kept. */
export async function shareYearEnd(businessId: string, packageId: string, _prev: ShareState): Promise<ShareState> {
  const m = await exporter(businessId);
  const s = await sharePackage(ledger, m.actor, packageId);
  if (!s) return { error: "This package isn't ready to share." };
  const h = await headers();
  const host = h.get("x-forwarded-host") ?? h.get("host");
  const proto = h.get("x-forwarded-proto") ?? (host?.startsWith("localhost") ? "http" : "https");
  revalidatePath(`/b/${businessId}/export`);
  return { url: `${proto}://${host}/share/${s.token}`, expires: s.expiresAt.toISOString() };
}

export async function unshareYearEnd(businessId: string, packageId: string) {
  const m = await exporter(businessId);
  await unsharePackage(ledger, m.actor, packageId);
  revalidatePath(`/b/${businessId}/export`);
}

async function changeLock(businessId: string, through: string | null) {
  const m = await requireMembership(businessId);
  const path = `/b/${businessId}/export`;
  let problem: string | null = m.role === "owner" ? null : "Only an owner can lock or unlock the books.";
  if (!problem) {
    try {
      await ledger.tx(m.actor, (db) => setLock(db, businessId, through));
    } catch (e) {
      if (!(e instanceof LockError)) throw e;
      problem = e.message;
    }
  }
  revalidatePath(`/b/${businessId}`, "layout");
  redirect(problem ? `${path}?lockError=${encodeURIComponent(problem)}#lock` : `${path}?lock=${through ? "on" : "off"}#lock`);
}

/** Locks every entry dated on or before the chosen day. */
export async function lockBooks(businessId: string, form: FormData) {
  await changeLock(businessId, String(form.get("through") ?? ""));
}

/** Lets every date be changed again. */
export async function unlockBooks(businessId: string) {
  await changeLock(businessId, null);
}
