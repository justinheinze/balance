"use server";
import { redirect } from "next/navigation";
import { endAllSessions, signOut } from "@/lib/auth";
import { pool } from "@/lib/db";
import { LeavingError, deleteAccount } from "@/lib/leaving";
import { requireUserId } from "@/lib/session";

/** Ends every sign-in this person has, on every device, this one included. */
export async function signOutEverywhere() {
  const userId = await requireUserId();
  await endAllSessions(userId);
  await signOut({ redirectTo: "/signin" });
}

/** Deletes the signed-in person's account, once they've typed their email back. */
export async function deleteMyAccount(form: FormData) {
  const userId = await requireUserId();
  const email = ((await pool.query("SELECT email FROM auth.users WHERE id = $1", [userId])).rows[0]?.email as string | undefined) ?? "";
  if (!email || String(form.get("email") ?? "").trim().toLowerCase() !== email.toLowerCase()) redirect("/account?problem=email#delete");
  try {
    await deleteAccount(userId);
  } catch (e) {
    if (!(e instanceof LeavingError)) throw e;
    redirect("/account?problem=owner#delete");
  }
  await signOut({ redirectTo: "/signin" });
}
