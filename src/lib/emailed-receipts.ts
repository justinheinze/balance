import "server-only";
import { inboundEmailFromEnv, type InboundEmail } from "@/adapters/inbound-email";
import { keepEmail } from "@/core/emailed-receipts";
import { pool } from "./db";
import { businessChanged } from "./kept";
import { files } from "./files";
import { billingLocked } from "./billing";
import { roomToStore } from "./limits";

/** The service that receives mail, or null when this copy of two pans has none set up. */
export const inbound = inboundEmailFromEnv();

/** Receipts by email needs both somewhere to receive mail and somewhere to keep files. */
export const emailedReceiptsReady = () => Boolean(inbound && files);

/** Keep what an arrived email holds. Returns how many files were kept. */
export async function keepArrived(email: InboundEmail, domain: string): Promise<number> {
  if (!files) return 0;
  const store = files;
  return keepEmail({
    query: (sql, params) => pool.query(sql, params), put: (p, b, t) => store.put(p, b, { contentType: t }), remove: (p) => store.remove(p), changed: businessChanged,
    // Mail arrives with nobody signed in, so it goes around the check every
    // transaction makes: a read-only business keeps nothing new, here as everywhere.
    room: async (businessId, bytes) => !(await billingLocked(businessId)) && roomToStore(businessId, bytes),
  }, email, domain);
}
