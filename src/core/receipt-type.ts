// What kind of file a receipt is, read from its first bytes rather than from
// what the sender says it is. The same five kinds the receipts table allows.

export const RECEIPT_TYPES: Record<string, string> = {
  "image/jpeg": "jpg", "image/png": "png", "image/heic": "heic", "image/webp": "webp", "application/pdf": "pdf",
};
export const MAX_RECEIPT_BYTES = 10 * 1024 * 1024;

const HEIC_BRANDS = ["heic", "heix", "hevc", "hevx", "heim", "heis", "mif1", "msf1"];

/** The content type of a JPEG, PNG, WebP, HEIC or PDF file, or null for anything else. */
export function sniffReceiptType(b: Uint8Array): string | null {
  const ascii = (from: number, to: number) => String.fromCharCode(...b.subarray(from, to));
  if (b.length < 12) return null;
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b[0] === 0x89 && ascii(1, 4) === "PNG") return "image/png";
  if (ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return "image/webp";
  if (ascii(4, 8) === "ftyp" && HEIC_BRANDS.includes(ascii(8, 12))) return "image/heic";
  // A PDF may start with a few stray bytes before its header.
  if (ascii(0, Math.min(b.length, 1024)).includes("%PDF-")) return "application/pdf";
  return null;
}
