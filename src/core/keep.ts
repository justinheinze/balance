// How an answer is turned into text to be kept on the server, and back (src/lib/kept.ts).

/** Thrown when an answer can't be kept faithfully. The caller uses the fresh answer and keeps nothing. */
export class NotKept extends Error {}

// Kept answers are stored as text. Dates, Maps and Sets would not come back as
// themselves, so they are marked on the way in and rebuilt on the way out.
// Anything else that text can't hold is refused (NotKept) rather than kept wrong.
export function pack(value: unknown): string {
  return JSON.stringify(value, function (this: Record<string, unknown>, k, v) {
    const raw = this[k];
    if (raw instanceof Date) return { $date: raw.toISOString() };
    if (raw instanceof Map) return { $map: [...raw.entries()] };
    if (raw instanceof Set) return { $set: [...raw.values()] };
    if (typeof raw === "function" || typeof raw === "bigint" || typeof raw === "symbol") throw new NotKept(`a ${typeof raw} at "${k}"`);
    if (typeof raw === "number" && !Number.isFinite(raw)) throw new NotKept(`${raw} at "${k}"`);
    if (raw && typeof raw === "object" && !Array.isArray(raw)) {
      // Only plain data comes back the same. A class instance (a luxon date, a file's bytes) would not.
      const proto = Object.getPrototypeOf(raw);
      if (proto !== Object.prototype && proto !== null) throw new NotKept(`a ${raw.constructor?.name ?? "object"} at "${k}"`);
      if ("$date" in raw || "$map" in raw || "$set" in raw) throw new NotKept(`a reserved key at "${k}"`);
    }
    return v;
  });
}
export function unpack<T>(text: string): T {
  return JSON.parse(text, (_k, v) => {
    if (!v || typeof v !== "object" || Array.isArray(v)) return v;
    const keys = Object.keys(v);
    if (keys.length !== 1) return v;
    if (typeof v.$date === "string") return new Date(v.$date);
    if (Array.isArray(v.$map)) return new Map(v.$map);
    if (Array.isArray(v.$set)) return new Set(v.$set);
    return v;
  }) as T;
}
