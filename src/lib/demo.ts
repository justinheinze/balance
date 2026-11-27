import "server-only";
import { del, list, put } from "@vercel/blob";

// Demo mode: while DEMO_MODE is "on", onboarding offers to fill the new
// business with sample data. Turn it off before real businesses sign up;
// sample businesses already made keep working and can still be deleted.
export function demoModeOn(): boolean {
  return ["on", "true", "1", "yes"].includes((process.env.DEMO_MODE ?? "").trim().toLowerCase());
}

/** Stores a sample receipt in the private blob store. False when there is no store or the upload failed. */
export async function storeSampleReceipt(pathname: string, bytes: Uint8Array, contentType: string): Promise<boolean> {
  if (!process.env.BLOB_READ_WRITE_TOKEN) return false;
  try {
    await put(pathname, Buffer.from(bytes), { access: "private", contentType, addRandomSuffix: false, allowOverwrite: true });
    return true;
  } catch {
    return false;
  }
}

/** Deletes a sample business's receipts and year-end packages from the blob store. Best effort. */
export async function removeSampleFiles(businessId: string): Promise<void> {
  if (!process.env.BLOB_READ_WRITE_TOKEN) return;
  for (const prefix of [`receipts/${businessId}/`, `packages/${businessId}/`]) {
    try {
      let cursor: string | undefined;
      do {
        const page = await list({ prefix, cursor, limit: 1000 });
        if (page.blobs.length) await del(page.blobs.map((b) => b.url));
        cursor = page.hasMore ? page.cursor : undefined;
      } while (cursor);
    } catch {
      // Leftover files are private and unreachable once the business is gone.
    }
  }
}
