"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import {
  addItem, addLot, backInStock, ItemInput, LEAVE_STATUSES, linkSale, LotInput, markLeft, parseLotLines, setPersonalSale,
  toMinor, updateItem, voidItem, type LeaveStatus,
} from "@/core/items";
import { can } from "@/core/roles";
import { ledger } from "@/lib/db";
import { requireMembership } from "@/lib/session";

const UUID = /^[0-9a-f-]{36}$/;
const go = (path: string, key: "error" | "saved", value: string): never =>
  redirect(`${path}${path.includes("?") ? "&" : "?"}${key}=${encodeURIComponent(value)}`);

/** Errors from the books lock come back with code BK001; say so plainly. */
function reason(e: unknown, fallback: string): string {
  const err = e as { code?: string; message?: string };
  if (err?.code === "BK001") return "That date is in a year whose books are locked. Unlock the year first, or pick a later date.";
  if (err?.code === "23505") return "Another item already uses that code.";
  if (err instanceof Error && !("code" in err)) return err.message;
  return fallback;
}

async function writer(businessId: string, path: string) {
  const m = await requireMembership(businessId);
  if (!can(m.role, "recordExpense")) go(path, "error", "Only an owner or bookkeeper can change items.");
  return m;
}

function itemFields(form: FormData) {
  return ItemInput.safeParse({
    name: form.get("name") ?? "", sku: form.get("sku") ?? "", cost: String(form.get("cost") ?? "").replace(/[$,\s]/g, "") || "0",
    acquiredOn: form.get("acquiredOn") ?? "", source: form.get("source") ?? "", note: form.get("note") ?? "",
    personal: form.get("personal") === "on",
  });
}

const expenseOf = (form: FormData) => {
  const e = String(form.get("expenseId") ?? "");
  return UUID.test(e) ? e : null;
};

export async function createItem(businessId: string, form: FormData) {
  const path = `/b/${businessId}/items`;
  const m = await writer(businessId, path);
  const parsed = itemFields(form);
  if (!parsed.success) go(path, "error", `Please check: ${parsed.error!.issues[0]?.message}.`);
  let error: string | null = null;
  try {
    await ledger.tx(m.actor, (db) => addItem(db, businessId, { ...parsed.data!, expenseId: expenseOf(form) }));
  } catch (e) {
    error = reason(e, "That item couldn't be saved. Try again.");
  }
  if (error) go(path, "error", error);
  revalidatePath(path);
  go(path, "saved", `${parsed.data!.name} added.`);
}

export async function createLot(businessId: string, form: FormData) {
  const path = `/b/${businessId}/items`;
  const m = await writer(businessId, path);
  const parsed = LotInput.safeParse({
    name: form.get("lotName") ?? "", total: String(form.get("total") ?? "").replace(/[$,\s]/g, ""),
    acquiredOn: form.get("acquiredOn") ?? "", source: form.get("source") ?? "", lines: form.get("lines") ?? "",
  });
  if (!parsed.success) go(path, "error", `Please check: ${parsed.error!.issues[0]?.message}.`);
  let error: string | null = null;
  let n = 0;
  try {
    const lines = parseLotLines(parsed.data!.lines);
    n = await ledger.tx(m.actor, (db) => addLot(db, businessId, {
      name: parsed.data!.name, totalMinor: toMinor(parsed.data!.total), acquiredOn: parsed.data!.acquiredOn,
      source: parsed.data!.source, lines, expenseId: expenseOf(form),
    }));
  } catch (e) {
    error = reason(e, "That lot couldn't be saved. Try again.");
  }
  if (error) go(path, "error", error);
  revalidatePath(path);
  go(path, "saved", `${parsed.data!.name}: ${n} item${n === 1 ? "" : "s"} added.`);
}

export async function saveItem(businessId: string, itemId: string, form: FormData) {
  const path = `/b/${businessId}/items/${itemId}`;
  const m = await writer(businessId, path);
  if (!UUID.test(itemId)) go(path, "error", "That item wasn't found.");
  const parsed = itemFields(form);
  if (!parsed.success) go(path, "error", `Please check: ${parsed.error!.issues[0]?.message}.`);
  let error: string | null = null;
  try {
    const ok = await ledger.tx(m.actor, (db) => updateItem(db, businessId, itemId, parsed.data!));
    if (!ok) error = "That item wasn't found.";
  } catch (e) {
    error = reason(e, "That item couldn't be saved. Try again.");
  }
  if (error) go(path, "error", error);
  go(path, "saved", "Saved.");
}

export async function leaveItem(businessId: string, itemId: string, form: FormData) {
  const path = `/b/${businessId}/items/${itemId}`;
  const m = await writer(businessId, path);
  const status = String(form.get("status") ?? "") as LeaveStatus;
  if (!UUID.test(itemId) || !LEAVE_STATUSES.includes(status)) go(path, "error", "Pick what happened to it.");
  let error: string | null = null;
  try {
    const ok = await ledger.tx(m.actor, (db) => markLeft(db, businessId, itemId, status, String(form.get("on") ?? "")));
    if (!ok) error = "Only an item on hand can be marked this way.";
  } catch (e) {
    error = reason(e, "That couldn't be saved. Try again.");
  }
  if (error) go(path, "error", error);
  go(path, "saved", "Marked.");
}

export async function restockItem(businessId: string, itemId: string) {
  const path = `/b/${businessId}/items/${itemId}`;
  const m = await writer(businessId, path);
  let error: string | null = null;
  try {
    const ok = UUID.test(itemId) && await ledger.tx(m.actor, (db) => backInStock(db, businessId, itemId));
    if (!ok) error = "That item wasn't found.";
  } catch (e) {
    error = reason(e, "That couldn't be changed. Try again.");
  }
  if (error) go(path, "error", error);
  go(path, "saved", "Back on hand.");
}

export async function removeItem(businessId: string, itemId: string) {
  const path = `/b/${businessId}/items/${itemId}`;
  const m = await writer(businessId, path);
  let error: string | null = null;
  try {
    const ok = UUID.test(itemId) && await ledger.tx(m.actor, (db) => voidItem(db, businessId, itemId));
    if (!ok) error = "A sold item keeps its sale. Put it back on hand first.";
  } catch (e) {
    error = reason(e, "That couldn't be removed. Try again.");
  }
  if (error) go(path, "error", error);
  go(`/b/${businessId}/items`, "saved", "Item removed from the list.");
}

/** Links an on-hand item to the payment it sold in. Used from the payment page. */
export async function sellItem(businessId: string, paymentId: string, form: FormData) {
  const path = `/b/${businessId}/payments/${paymentId}`;
  const m = await writer(businessId, path);
  const itemId = String(form.get("itemId") ?? "");
  if (!UUID.test(paymentId) || !UUID.test(itemId)) go(path, "error", "Pick the item that sold.");
  let error: string | null = null;
  try {
    const ok = await ledger.tx(m.actor, (db) => linkSale(db, businessId, itemId, paymentId));
    if (!ok) error = "That item isn't on hand any more.";
  } catch (e) {
    error = reason(e, "That couldn't be linked. Try again.");
  }
  if (error) go(path, "error", error);
  go(path, "saved", "Item linked to this sale.");
}

export async function unsellItem(businessId: string, paymentId: string, itemId: string) {
  const path = `/b/${businessId}/payments/${paymentId}`;
  const m = await writer(businessId, path);
  let error: string | null = null;
  try {
    const ok = UUID.test(itemId) && await ledger.tx(m.actor, (db) => backInStock(db, businessId, itemId));
    if (!ok) error = "That item wasn't found.";
  } catch (e) {
    error = reason(e, "That couldn't be changed. Try again.");
  }
  if (error) go(path, "error", error);
  go(path, "saved", "Item is back on hand.");
}

export async function markPersonalSale(businessId: string, paymentId: string, form: FormData) {
  const path = `/b/${businessId}/payments/${paymentId}`;
  const m = await writer(businessId, path);
  const personal = form.get("personal") === "yes";
  let error: string | null = null;
  try {
    if (UUID.test(paymentId)) await ledger.tx(m.actor, (db) => setPersonalSale(db, businessId, paymentId, personal));
  } catch (e) {
    error = reason(e, "That couldn't be changed. Try again.");
  }
  if (error) go(path, "error", error);
  go(path, "saved", personal ? "Marked as a sale of your own things. It's off the profit and loss." : "Counted as a business sale again.");
}
