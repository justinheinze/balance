"use server";
import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { manualAdapter } from "@/adapters/manual";
import { manualConnection } from "@/core/ledger";
import { MoneyParseError, parseAmount } from "@/core/money";
import { classifyPayee, PAY_ARRANGEMENTS, type PayArrangement } from "@/core/practitioners";
import { can } from "@/core/roles";
import { ledger } from "@/lib/db";
import { requireMembership } from "@/lib/session";

const UUID = /^[0-9a-f-]{36}$/;
const back = (path: string, key: "error" | "saved", value: string): never => redirect(`${path}?${key}=${encodeURIComponent(value)}`);
const arrangement = (v: FormDataEntryValue | null): PayArrangement | null =>
  PAY_ARRANGEMENTS.some((a) => a.value === v) ? (v as PayArrangement) : null;

/** Adds a practitioner by name, through the manual entry adapter like every other record. */
export async function addPractitioner(businessId: string, form: FormData) {
  const m = await requireMembership(businessId);
  const list = `/b/${businessId}/practitioners`;
  if (!can(m.role, "managePayees")) back(list, "error", "Only an owner or bookkeeper can add practitioners.");
  const name = String(form.get("name") ?? "").trim();
  if (!name || name.length > 120) back(list, "error", "Enter the practitioner's name.");
  const how = arrangement(form.get("arrangement"));
  const conn = manualConnection(businessId);
  const entryId = String(form.get("entryId") ?? "");
  const body = { entryType: "party", entryId: UUID.test(entryId) ? entryId : randomUUID(), partyType: "practitioner", party: { name } };
  let id: string | null = null;
  try {
    const inputs = await manualAdapter.handleWebhook!({ headers: {}, body, authenticatedUserId: m.actor.userId }, conn);
    const res = await ledger.ingest(m.actor, manualAdapter, conn, inputs);
    if (res.failed.length) throw new Error("failed");
    id = await ledger.tx(m.actor, async (db) => {
      const pid = (await db.query("SELECT id FROM parties WHERE business_id = $1 AND source = 'manual' AND external_id = $2", [businessId, body.entryId])).rows[0].id as string;
      if (how) await classifyPayee(db, businessId, pid, { arrangement: how, contractor: how === "contractor", w9OnFile: false });
      return pid;
    });
  } catch {
    back(list, "error", "That practitioner couldn't be added. Try again.");
  }
  revalidatePath(`/b/${businessId}`, "layout");
  back(`${list}/${id}`, "saved", `${name} added.`);
}

/** Sets how a practitioner or vendor is paid, whether they're a contractor, and whether a W-9 is on file. */
export async function classify(businessId: string, partyId: string, form: FormData) {
  const m = await requireMembership(businessId);
  const path = `/b/${businessId}/practitioners/${partyId}`;
  if (!can(m.role, "managePayees") || !UUID.test(partyId)) back(path, "error", "Only an owner or bookkeeper can change this.");
  let error: string | null = null;
  try {
    await ledger.tx(m.actor, (db) => classifyPayee(db, businessId, partyId, {
      arrangement: arrangement(form.get("arrangement")),
      contractor: form.get("contractor") === "on",
      w9OnFile: form.get("w9") === "on",
    }));
  } catch {
    error = "That couldn't be saved. Try again.";
  }
  revalidatePath(`/b/${businessId}`, "layout");
  if (error) back(path, "error", error);
  back(path, "saved", "Saved.");
}

/**
 * Records tips paid out to a practitioner: an expense naming them, in the
 * "Tips owed to practitioners" category, so it pays down what they're owed
 * and stays off the P&L.
 */
export async function payOutTips(businessId: string, partyId: string, form: FormData) {
  const m = await requireMembership(businessId);
  const path = `/b/${businessId}/practitioners/${partyId}`;
  if (!can(m.role, "managePayees") || !UUID.test(partyId)) back(path, "error", "Only an owner or bookkeeper can pay out tips.");
  let error: string | null = null;
  try {
    const { currency, category } = await ledger.tx(m.actor, async (db) => ({
      currency: (await db.query("SELECT currency FROM businesses WHERE id = $1", [businessId])).rows[0].currency as string,
      category: (await db.query("SELECT id FROM categories WHERE business_id = $1 AND template_key = 'liab_tips'", [businessId])).rows[0]?.id as string | undefined,
    }));
    if (!category) throw new Error("no tips category");
    const amountMinor = Math.abs(parseAmount(String(form.get("amount") ?? "").trim(), currency));
    if (amountMinor === 0) throw new MoneyParseError("zero");
    const date = String(form.get("date") ?? "");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error("date");
    const account = String(form.get("accountId") ?? "");
    const entryId = String(form.get("entryId") ?? "");
    const body = {
      entryType: "expense", entryId: UUID.test(entryId) ? entryId : randomUUID(), incurredOn: date, vendorRef: `db:${partyId}`,
      ...(UUID.test(account) ? { paymentAccountId: account } : {}),
      memo: "Tips paid out", lines: [{ categoryId: category, amountMinor }],
    };
    const conn = manualConnection(businessId);
    const inputs = await manualAdapter.handleWebhook!({ headers: {}, body, authenticatedUserId: m.actor.userId }, conn);
    const res = await ledger.ingest(m.actor, manualAdapter, conn, inputs);
    if (res.failed.length) throw new Error("failed");
  } catch (e) {
    error = e instanceof MoneyParseError ? "Enter an amount like 120.00." : "The payout couldn't be saved. Check the date and amount.";
  }
  revalidatePath(`/b/${businessId}`, "layout");
  if (error) back(path, "error", error);
  back(path, "saved", "Tip payout recorded.");
}
