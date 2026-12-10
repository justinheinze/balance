import { describe, expect, it } from "vitest";
import { DateTime } from "luxon";
import { NotKept, pack, unpack } from "./keep";

describe("keeping an answer as text", () => {
  it("brings plain data, dates, maps and sets back as they were", () => {
    const value = {
      rows: [{ id: "a", at: new Date("2026-12-10T13:00:00.000Z"), amount: "1234", note: null, tags: ["x", "y"] }],
      byId: new Map([["a", { when: new Date("2026-01-02T00:00:00.000Z") }]]),
      seen: new Set(["a", "b"]),
      count: 0, ok: false, empty: "",
    };
    const back = unpack<typeof value>(pack(value));
    expect(back).toEqual(value);
    expect(back.rows[0]!.at).toBeInstanceOf(Date);
    expect(back.byId.get("a")!.when.getTime()).toBe(value.byId.get("a")!.when.getTime());
    expect(back.seen.has("b")).toBe(true);
  });

  it("refuses what would not come back the same", () => {
    expect(() => pack({ now: DateTime.now() })).toThrow(NotKept);
    expect(() => pack({ bytes: Buffer.from("x") })).toThrow(NotKept);
    expect(() => pack({ f: () => 1 })).toThrow(NotKept);
    expect(() => pack({ n: 10n })).toThrow(NotKept);
    expect(() => pack({ n: NaN })).toThrow(NotKept);
    expect(() => pack({ row: { $date: "not ours" } })).toThrow(NotKept);
  });

  it("keeps a missing answer as null", () => {
    expect(unpack(pack(null))).toBeNull();
  });
});
