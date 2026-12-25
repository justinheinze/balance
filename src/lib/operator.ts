import "server-only";
import { notFound } from "next/navigation";
import { isOperator } from "@/core/operator";
import { pool } from "./db";
import { requireUserId } from "./session";

/**
 * The signed-in person, if OPERATOR_EMAILS names them; otherwise "not found",
 * the same as if the page didn't exist. The address is read from the
 * database, not from the sign-in cookie, so it is the one they proved they own.
 */
export async function requireOperator(): Promise<{ userId: string; email: string }> {
  const userId = await requireUserId();
  const row = (await pool.query("SELECT email::text AS email FROM auth.users WHERE id = $1 AND deleted_at IS NULL AND email_verified IS NOT NULL", [userId])).rows[0];
  if (!row || !isOperator(row.email)) notFound();
  return { userId, email: row.email };
}
