import "server-only";
import { files } from "./files";

// Demo mode: while DEMO_MODE is "on", onboarding offers to fill the new
// business with sample data. Turn it off before real businesses sign up;
// sample businesses already made keep working and can still be deleted.
export function demoModeOn(): boolean {
  return ["on", "true", "1", "yes"].includes((process.env.DEMO_MODE ?? "").trim().toLowerCase());
}

/** Stores a sample receipt in private file storage. False when there is no store or the upload failed. */
export async function storeSampleReceipt(pathname: string, bytes: Uint8Array, contentType: string): Promise<boolean> {
  if (!files) return false;
  try {
    await files.put(pathname, bytes, { contentType, overwrite: true });
    return true;
  } catch {
    return false;
  }
}

/** Deletes a sample business's receipts and year-end packages from file storage. Best effort. */
export async function removeSampleFiles(businessId: string): Promise<void> {
  if (!files) return;
  for (const prefix of [`receipts/${businessId}/`, `packages/${businessId}/`]) {
    try {
      await files.removePrefix(prefix);
    } catch {
      // Leftover files are private and unreachable once the business is gone.
    }
  }
}
