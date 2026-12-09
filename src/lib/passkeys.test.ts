import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("./db", () => ({ pool: { query: vi.fn() } }));
vi.mock("./rate-limit", () => ({ overLimit: vi.fn() }));

process.env.AUTH_SECRET = "test-secret-test-secret-test-secret";
const { challengeIsValid, cleanName, newChallenge } = await import("./passkeys");

describe("passkey challenges", () => {
  it("checks out for the purpose it was made for", () => {
    const c = newChallenge("signin");
    expect(challengeIsValid(c, "signin")).toBe(true);
  });

  it("won't do for another purpose or another user", () => {
    expect(challengeIsValid(newChallenge("signin"), "register.u1")).toBe(false);
    expect(challengeIsValid(newChallenge("register.u1"), "register.u2")).toBe(false);
  });

  it("expires after five minutes", () => {
    const c = newChallenge("signin");
    expect(challengeIsValid(c, "signin", Date.now() + 4 * 60_000)).toBe(true);
    expect(challengeIsValid(c, "signin", Date.now() + 6 * 60_000)).toBe(false);
  });

  it("can't be altered or made up", () => {
    const [nonce, exp, sig] = newChallenge("signin").split(".");
    expect(challengeIsValid(`${nonce}.${Number(exp) + 3600}.${sig}`, "signin")).toBe(false);
    expect(challengeIsValid(`x${nonce}.${exp}.${sig}`, "signin")).toBe(false);
    expect(challengeIsValid("", "signin")).toBe(false);
    expect(challengeIsValid("a.b.c", "signin")).toBe(false);
  });
});

describe("cleanName", () => {
  it("keeps names to one short line", () => {
    expect(cleanName("  My\niPhone ")).toBe("My iPhone");
    expect(cleanName("")).toBe("Passkey");
    expect(cleanName("x".repeat(80))).toHaveLength(60);
  });
});
