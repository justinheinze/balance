import { describe, expect, it } from "vitest";
import { clientCode, redactValue, redactor } from "./redact";

// Fake names and numbers only.
const ctx = {
  clients: [
    { id: "8f2c3a50-0000-4000-8000-000000000001", name: "Ann Lee" },
    { id: "8f2c3a50-0000-4000-8000-000000000002", name: "Ann" },
    { id: "8f2c3a50-0000-4000-8000-000000000003", name: "Jordan O'Neil" },
  ],
  accountNicknames: ["Main checking"],
};
const r = redactor(ctx);

describe("redact", () => {
  it("replaces client names with a stable code, longest name first", () => {
    const out = r("Massage for Ann Lee, gift card from Ann");
    expect(out).toBe(`Massage for ${clientCode(ctx.clients[0]!.id)}, gift card from ${clientCode(ctx.clients[1]!.id)}`);
    expect(clientCode(ctx.clients[0]!.id)).toMatch(/^Client [0-9A-F]{4}$/);
    expect(clientCode(ctx.clients[0]!.id)).toBe(clientCode(ctx.clients[0]!.id));
  });

  it("matches names regardless of case and spacing, but not inside other words", () => {
    expect(r("TRANSFER FROM ANN  LEE")).toContain(clientCode(ctx.clients[0]!.id));
    expect(r("jordan o'neil paid")).toContain(clientCode(ctx.clients[2]!.id));
    expect(r("Annual linen service")).toBe("Annual linen service");
  });

  it("masks account and card numbers, emails and phone numbers", () => {
    expect(r("Card 4111 1111 1111 1234 declined")).toBe("Card ••••1234 declined");
    expect(r("Transfer to 000123456789")).toBe("Transfer to ••••6789");
    expect(r("Receipt sent to someone@example.test")).toBe("Receipt sent to [email]");
    expect(r("Call (512) 555-0100 or +1 512.555.0199")).toBe("Call [phone] or [phone]");
  });

  it("keeps dates, amounts and ordinary words", () => {
    expect(r("2026-11-05 SPOTLESS LINEN 84.20")).toBe("2026-11-05 SPOTLESS LINEN 84.20");
  });

  it("leaves record ids alone, even ones full of digits", () => {
    expect(r("id 12345678-1234-4123-8123-123456789012 at 2026-11-05")).toBe("id 12345678-1234-4123-8123-123456789012 at 2026-11-05");
  });

  it("replaces account nicknames", () => {
    expect(r("Transfer from main checking")).toBe("Transfer from [account]");
  });

  it("redacts every string in a nested value, leaving keys and numbers", () => {
    const out = redactValue({ lines: [{ description: "Payment app Ann Lee", amountMinor: 12000 }], "Ann Lee": 1 }, ctx);
    expect(out).toEqual({ lines: [{ description: `Payment app ${clientCode(ctx.clients[0]!.id)}`, amountMinor: 12000 }], "Ann Lee": 1 });
  });
});
