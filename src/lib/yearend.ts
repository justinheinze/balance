import "server-only";
import { logsMileage, worksFromHome } from "@/core/home-mileage";
import type { Actor } from "@/core/ledger";
import { buildPackage, type PackageStorage } from "@/core/yearend/build";
import type { PackageOptions } from "@/core/yearend/reports";
import { exportLedger } from "./db";
import { fileResponse, files } from "./files";
import { planFor, PROFILE_SOURCE_COLUMNS } from "./sources";
import { notifyPackageReady } from "./push";

const noStorage = () => new Error("No file storage is set up (BLOB_READ_WRITE_TOKEN or FILE_STORAGE_DIR).");

/** Private file storage. Nothing here is ever public. */
export const blobStorage: PackageStorage = {
  async read(pathname) {
    const stream = files && (await files.get(pathname));
    return stream ? new Uint8Array(await new Response(stream).arrayBuffer()) : null;
  },
  async write(pathname, body) {
    if (!files) throw noStorage();
    await files.put(pathname, body, { contentType: "application/zip", overwrite: true, large: true });
  },
  async remove(pathname) {
    if (!files) throw noStorage();
    await files.remove(pathname);
  },
};

/** Which reports the package holds, from the business's onboarding answers. */
export async function packageOptions(actor: Actor): Promise<PackageOptions> {
  return exportLedger.tx(actor, async (db) => {
    const p = (await db.query(`SELECT ${PROFILE_SOURCE_COLUMNS}, collects_sales_tax, practitioner_arrangement, work_locations FROM business_profiles WHERE business_id = $1`, [actor.businessId])).rows[0];
    return {
      salesTax: p?.collects_sales_tax !== false, practitioners: p?.practitioner_arrangement !== "owner_only", deposits: planFor(p).features.deposits,
      homeOrRoad: worksFromHome(p?.work_locations) || logsMileage(p?.work_locations),
    };
  });
}

/** Builds a package as the member who asked for it. Never throws: failures are recorded on the package. */
export async function runPackageBuild(actor: Actor, packageId: string) {
  try {
    const r = await buildPackage(exportLedger, actor, packageId, blobStorage, await packageOptions(actor));
    if (r === "ready") await notifyPackageReady(actor);
    return r;
  } catch {
    return "failed" as const;
  }
}

/** Sends a stored package as a download. */
export async function streamPackage(pathname: string, filename: string): Promise<Response> {
  const ascii = filename.replace(/[^\x20-\x7E]/g, "_").replace(/["\\]/g, "");
  return fileResponse(pathname, {
    "Content-Type": "application/zip",
    "Content-Disposition": `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`,
  });
}
