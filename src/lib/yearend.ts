import "server-only";
import { logsMileage, worksFromHome } from "@/core/home-mileage";
import { del, get, put } from "@vercel/blob";
import type { Actor } from "@/core/ledger";
import { buildPackage, type PackageStorage } from "@/core/yearend/build";
import type { PackageOptions } from "@/core/yearend/reports";
import { ledger } from "./db";
import { planFor, PROFILE_SOURCE_COLUMNS } from "./sources";

/** The private blob store. Nothing here is ever public. */
export const blobStorage: PackageStorage = {
  async read(pathname) {
    const blob = await get(pathname, { access: "private" });
    if (!blob || !("stream" in blob) || !blob.stream) return null;
    return new Uint8Array(await new Response(blob.stream).arrayBuffer());
  },
  async write(pathname, body) {
    await put(pathname, body, { access: "private", contentType: "application/zip", addRandomSuffix: false, allowOverwrite: true, multipart: true });
  },
  async remove(pathname) {
    await del(pathname);
  },
};

/** Which reports the package holds, from the business's onboarding answers. */
export async function packageOptions(actor: Actor): Promise<PackageOptions> {
  return ledger.tx(actor, async (db) => {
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
    return await buildPackage(ledger, actor, packageId, blobStorage, await packageOptions(actor));
  } catch {
    return "failed" as const;
  }
}

/** Sends a stored package as a download. */
export async function streamPackage(pathname: string, filename: string): Promise<Response> {
  const blob = await get(pathname, { access: "private" });
  if (!blob || !("stream" in blob) || !blob.stream) return new Response("Not found", { status: 404 });
  const ascii = filename.replace(/[^\x20-\x7E]/g, "_").replace(/["\\]/g, "");
  return new Response(blob.stream, {
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`,
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, no-store",
    },
  });
}
