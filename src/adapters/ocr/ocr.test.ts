import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { receiptTextReader } from ".";

const fixture = (f: string) => fs.readFileSync(path.join(__dirname, "fixtures", f));

describe("receipt text reader", () => {
  const reader = receiptTextReader();

  it("reads a receipt photo on this machine", async () => {
    const r = await reader.read({ data: fixture("receipt.png"), contentType: "image/png" });
    expect(r.text).toMatch(/LAVENDER SUPPLY/);
    expect(r.text).toMatch(/TOTAL[ .]+57\.09/);
    expect(r.confidence).toBeGreaterThan(0.6);
  }, 30_000);

  it("reads a PDF's text layer", async () => {
    const r = await reader.read({ data: fixture("receipt.pdf"), contentType: "application/pdf" });
    expect(r.text).toMatch(/TOTAL[ .]+57\.09/);
    expect(r.confidence).toBeNull();
  });

  it("refuses types it can't read", async () => {
    await expect(reader.read({ data: Buffer.from("x"), contentType: "image/heic" })).rejects.toThrow();
  });
});
