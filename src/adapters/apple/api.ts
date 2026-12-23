// App Store Connect API: just the monthly financial report download.
//
// Auth is a JSON Web Token signed with the team's API key (ES256, a .p8
// private key), good for at most 20 minutes, made fresh for each sync.
// GET /v1/financeReports?filter[reportType]=FINANCIAL&filter[regionCode]=ZZ
// returns one month's report for all regions, gzipped, in the same
// tab-separated format as the files downloaded from Payments and Financial
// Reports. filter[reportDate] looks like a calendar month but is Apple's fiscal
// year and period: the fiscal year starts at the end of September, so period
// 01 is October and "2027-01" is October 2026 (see fiscalPeriod). The rest of
// the feed names each month by its calendar month. A 404 means there's no
// report for that month (yet, or no sales).
// The API has no payments file, so it doesn't give the exchange rates.

import { createPrivateKey, sign, type KeyObject } from "node:crypto";
import { gunzipSync, strFromU8, unzipSync } from "fflate";
import { AdapterInputError, NeedsReauthError } from "@/core/adapter";

export const API_BASE = "https://api.appstoreconnect.apple.com";

export interface AppleKeys {
  issuerId: string;
  keyId: string;
  privateKey: string; // PEM text of the .p8 file
  vendorNumber: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Checks the shape of the keys before any call, in plain words. */
export function checkKeys(v: Record<string, string>): AppleKeys {
  const issuerId = (v.issuerId ?? "").trim();
  const keyId = (v.keyId ?? "").trim().toUpperCase();
  const vendorNumber = (v.vendorNumber ?? "").trim();
  const privateKey = (v.privateKey ?? "").trim();
  if (!UUID.test(issuerId)) throw new AdapterInputError("The issuer ID looks like 57246542-96fe-1a63-e053-0824d011072a. Copy it from the top of the API keys page.");
  if (!/^[A-Z0-9]{10}$/.test(keyId)) throw new AdapterInputError("The key ID is 10 letters and digits, shown next to the key's name.");
  if (!/^\d{5,12}$/.test(vendorNumber)) throw new AdapterInputError("The vendor number is digits only, shown at the top of Payments and Financial Reports.");
  if (!/-----BEGIN PRIVATE KEY-----[\s\S]+-----END PRIVATE KEY-----/.test(privateKey))
    throw new AdapterInputError("Paste the whole .p8 file, from -----BEGIN PRIVATE KEY----- to -----END PRIVATE KEY-----.");
  readKey(privateKey);
  return { issuerId, keyId, privateKey, vendorNumber };
}

function readKey(pem: string): KeyObject {
  let key: KeyObject;
  try {
    key = createPrivateKey({ key: pem, format: "pem" });
  } catch {
    throw new AdapterInputError("That private key couldn't be read. Paste the .p8 file exactly as downloaded.");
  }
  if (key.asymmetricKeyType !== "ec") throw new AdapterInputError("That isn't an App Store Connect API key (.p8).");
  return key;
}

const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");

/** A token for one sync, valid for 15 minutes. */
export function token(keys: AppleKeys, now: Date): string {
  const iat = Math.floor(now.getTime() / 1000);
  const body = `${b64({ alg: "ES256", kid: keys.keyId, typ: "JWT" })}.${b64({ iss: keys.issuerId, iat, exp: iat + 15 * 60, aud: "appstoreconnect-v1" })}`;
  const sig = sign("sha256", Buffer.from(body), { key: readKey(keys.privateKey), dsaEncoding: "ieee-p1363" });
  return `${body}.${sig.toString("base64url")}`;
}

/**
 * Apple's fiscal year and period (YYYY-MM) for the month it calls by this
 * calendar name (YYYY-MM): three months on, so October 2026 is 2027-01.
 */
export function fiscalPeriod(month: string): string {
  const m = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(month);
  if (!m) throw new Error(`Not a month: ${month}`);
  const n = Number(m[1]) * 12 + Number(m[2]) - 1 + 3;
  return `${Math.floor(n / 12)}-${String((n % 12) + 1).padStart(2, "0")}`;
}

/** The report for one month, by its calendar name (YYYY-MM), as text, or null when there's none. */
export async function financialReport(f: typeof fetch, keys: AppleKeys, month: string, now: Date): Promise<string | null> {
  const q = new URLSearchParams({
    "filter[reportType]": "FINANCIAL", "filter[regionCode]": "ZZ",
    "filter[reportDate]": fiscalPeriod(month), "filter[vendorNumber]": keys.vendorNumber,
  });
  const res = await f(`${API_BASE}/v1/financeReports?${q}`, {
    headers: { authorization: `Bearer ${token(keys, now)}`, accept: "application/a-gzip" },
  });
  if (res.status === 404) return null;
  if (res.status === 401) throw new NeedsReauthError("The App Store didn't accept this key.");
  if (res.status === 403)
    throw new AdapterInputError("This key can't open financial reports. Make a Team key with the Finance role (or Admin) and connect again.");
  if (res.status === 400) throw new AdapterInputError("The App Store didn't recognize the vendor number. Check it on Payments and Financial Reports.");
  if (!res.ok) throw new Error(`The App Store answered ${res.status}. Try again later.`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  try {
    return bytes[0] === 0x1f && bytes[1] === 0x8b ? strFromU8(gunzipSync(bytes)) : strFromU8(bytes);
  } catch {
    throw new Error("The App Store sent a report that couldn't be unpacked. Try again later.");
  }
}

/**
 * One month's sales summary (YYYY-MM) as text. Sales and Trends goes by the
 * calendar month, not Apple's fiscal periods, so the month is sent as is. It
 * names the app each in-app purchase belongs to. Null when there's none or the
 * key can't read it; grouping purchases under their app is a help, never a
 * reason to fail.
 */
export async function salesSummary(f: typeof fetch, keys: AppleKeys, month: string, now: Date): Promise<string | null> {
  // Version 1_0 is the only one Apple takes for this report. Keep the date as
  // YYYY-MM: Apple's API reference asks for YYYY-MM-DD, but the API refuses that
  // with "For daily and weekly reports, use format YYYY-MM-DD. For monthly, use
  // YYYY-MM. For yearly, use YYYY."
  const q = new URLSearchParams({
    "filter[frequency]": "MONTHLY", "filter[reportType]": "SALES", "filter[reportSubType]": "SUMMARY",
    "filter[version]": "1_0", "filter[reportDate]": month, "filter[vendorNumber]": keys.vendorNumber,
  });
  try {
    const res = await f(`${API_BASE}/v1/salesReports?${q}`, {
      headers: { authorization: `Bearer ${token(keys, now)}`, accept: "application/a-gzip" },
    });
    if (!res.ok) return null;
    const bytes = new Uint8Array(await res.arrayBuffer());
    const unpack = (b: Uint8Array) => (b[0] === 0x1f && b[1] === 0x8b ? strFromU8(gunzipSync(b)) : strFromU8(b));
    // Usually one gzipped file; a zip of them when the month has several.
    if (bytes[0] === 0x50 && bytes[1] === 0x4b) {
      const texts = Object.values(unzipSync(bytes)).map(unpack);
      return [texts[0] ?? "", ...texts.slice(1).map((t) => t.split(/\r?\n/).slice(1).join("\n"))].join("\n");
    }
    return unpack(bytes);
  } catch {
    return null;
  }
}
