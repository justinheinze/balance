// Payments and expenses saved on this device while there's no connection,
// sent to the books when it's back. Browser-only (IndexedDB).
//
// No duplicates: every entry carries the entry id its form made, and the
// ledger treats a second save with the same id as the same entry (the same
// thing that keeps a double-tap from saving twice). So an entry that reached
// the server but whose answer was lost can be sent again safely.
//
// Never silently dropped: an entry leaves the device only when the server
// says it's saved. One the server refuses (say, a category was removed) stays,
// with the reason, until the person discards it.
//
// What's kept: the entries themselves until they're sent (with a receipt
// photo if one was attached), and, for the offline screen, each business's
// name, currency and expense category names. Never clients, vendors, staff,
// reports or anything read back from the books. The business list is cleared
// on sign-out; unsent entries stay, tied to who saved them, and send only
// when that person is signed in again.

export type EntryKind = "payment" | "expense";

export interface QueuedEntry {
  entryId: string;
  kind: EntryKind;
  businessId: string;
  userId: string;
  /** e.g. "$45.00 payment, Nov 28": what the person sees while it waits. */
  summary: string;
  createdAt: string;
  /** Payment: the PaymentSubmission. Expense: the form's fields, a receipt as a Blob. */
  payload: unknown;
  /** Why the server refused it, when it did. Kept until discarded. */
  error?: string;
}

export interface OfflineBusiness {
  businessId: string;
  userId: string;
  name: string;
  currency: string;
  canPayment: boolean;
  canExpense: boolean;
  categories?: { id: string; name: string }[];
  savedAt: string;
}

const DB = "balance-offline";
const ENTRIES = "entries";
const BUSINESSES = "businesses";
export const QUEUE_EVENT = "balance-offline-queue";

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(ENTRIES)) db.createObjectStore(ENTRIES, { keyPath: "entryId" });
      if (!db.objectStoreNames.contains(BUSINESSES)) db.createObjectStore(BUSINESSES, { keyPath: "businessId" });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function run<T>(store: string, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> {
  const db = await open();
  try {
    return await new Promise<T | undefined>((resolve, reject) => {
      const tx = db.transaction(store, mode);
      const req = fn(tx.objectStore(store));
      tx.oncomplete = () => resolve(req ? req.result : undefined);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

function changed() {
  window.dispatchEvent(new Event(QUEUE_EVENT));
  try { new BroadcastChannel(QUEUE_EVENT).postMessage("changed"); } catch {}
}

/** Calls `fn` when the queue changes here or in another tab. */
export function onQueueChange(fn: () => void): () => void {
  window.addEventListener(QUEUE_EVENT, fn);
  let bc: BroadcastChannel | null = null;
  try { bc = new BroadcastChannel(QUEUE_EVENT); bc.onmessage = fn; } catch {}
  return () => { window.removeEventListener(QUEUE_EVENT, fn); bc?.close(); };
}

export const available = () => typeof indexedDB !== "undefined";

export async function addEntry(e: Omit<QueuedEntry, "createdAt">): Promise<void> {
  await run(ENTRIES, "readwrite", (s) => s.put({ ...e, createdAt: new Date().toISOString() }));
  changed();
}

export async function listEntries(userId?: string): Promise<QueuedEntry[]> {
  if (!available()) return [];
  const all = ((await run<QueuedEntry[]>(ENTRIES, "readonly", (s) => s.getAll())) ?? []) as QueuedEntry[];
  return all.filter((e) => !userId || e.userId === userId).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

export async function removeEntry(entryId: string): Promise<void> {
  await run(ENTRIES, "readwrite", (s) => s.delete(entryId));
  changed();
}

async function markRefused(entryId: string, error: string): Promise<void> {
  const e = (await run<QueuedEntry>(ENTRIES, "readonly", (s) => s.get(entryId))) as QueuedEntry | undefined;
  if (e) await run(ENTRIES, "readwrite", (s) => s.put({ ...e, error }));
  changed();
}

/** Updates this business's record for the offline screen in one step, so two writers can't undo each other. */
async function mergeBusiness(businessId: string, patch: Partial<OfflineBusiness>): Promise<void> {
  if (!available()) return;
  const db = await open();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(BUSINESSES, "readwrite");
      const store = tx.objectStore(BUSINESSES);
      const get = store.get(businessId);
      get.onsuccess = () => store.put({ ...get.result, ...patch, businessId, savedAt: new Date().toISOString() });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

export const saveBusiness = (b: Omit<OfflineBusiness, "savedAt">) => mergeBusiness(b.businessId, b);

/** The expense categories the offline screen offers (names only, from the expense form). */
export const saveCategories = (businessId: string, categories: { id: string; name: string }[]) => mergeBusiness(businessId, { categories });

export async function listBusinesses(): Promise<OfflineBusiness[]> {
  if (!available()) return [];
  const all = ((await run<OfflineBusiness[]>(BUSINESSES, "readonly", (s) => s.getAll())) ?? []) as OfflineBusiness[];
  return all.filter((b) => b.name && b.userId).sort((a, b) => b.savedAt.localeCompare(a.savedAt));
}

/** On sign-out: forget the business names and categories kept for the offline screen. */
export async function forgetBusinesses(): Promise<void> {
  if (!available()) return;
  await run(BUSINESSES, "readwrite", (s) => s.clear());
}

/** True when a failed save means "no connection" rather than "the server said no". */
export function isConnectionError(e: unknown): boolean {
  if (typeof navigator !== "undefined" && !navigator.onLine) return true;
  return e instanceof TypeError && /fetch|load failed|network|connection/i.test(e.message);
}

export type SendResult = { ok: true } | { ok: false; error: string };

/**
 * Sends this person's waiting entries, oldest first, one tab at a time.
 * Stops at the first connection failure and leaves the rest for next time.
 * Returns how many were sent.
 */
export async function sendWaiting(userId: string, send: (e: QueuedEntry) => Promise<SendResult>): Promise<number> {
  const go = async () => {
    let sent = 0;
    for (const e of await listEntries(userId)) {
      if (e.error) continue; // refused before; waits for the person
      let r: SendResult;
      try {
        r = await send(e);
      } catch (err) {
        if (isConnectionError(err)) break;
        r = { ok: false, error: "Something went wrong sending this. Try again, or discard it and enter it again." };
      }
      if (r.ok) { await removeEntry(e.entryId); sent++; } else await markRefused(e.entryId, r.error);
    }
    return sent;
  };
  // Two open tabs mustn't send the same entry at once.
  if (typeof navigator !== "undefined" && navigator.locks) return navigator.locks.request("balance-offline-send", go);
  return go();
}

/** Sends a refused entry again (after the person fixed what was wrong elsewhere, say). */
export async function retryEntry(entryId: string): Promise<void> {
  const e = (await run<QueuedEntry>(ENTRIES, "readonly", (s) => s.get(entryId))) as QueuedEntry | undefined;
  if (e) await run(ENTRIES, "readwrite", (s) => s.put({ ...e, error: undefined }));
  changed();
}

/** An expense form's fields, as stored: FormData can't go into IndexedDB, its entries can. */
export function formFields(form: FormData): [string, FormDataEntryValue][] {
  const out: [string, FormDataEntryValue][] = [];
  form.forEach((v, k) => { if (typeof v === "string" || v.size > 0) out.push([k, v]); });
  return out;
}
export function toFormData(fields: [string, FormDataEntryValue][]): FormData {
  const f = new FormData();
  for (const [k, v] of fields) f.append(k, v);
  return f;
}
