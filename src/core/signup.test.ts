import { describe, expect, it } from "vitest";
import { allowList, maySignIn, onAllowList, signupMode } from "./signup";

describe("who may sign up", () => {
  const facts = { mode: "invite" as const, allowed: allowList("owner@example.com, @mysalon.com"), known: false, firstAccount: false };

  it("defaults to invite-only", () => {
    expect(signupMode(undefined)).toBe("invite");
    expect(signupMode("")).toBe("invite");
    expect(signupMode("anything")).toBe("invite");
    expect(signupMode(" Open ")).toBe("open");
  });

  it("lets anyone in when sign-up is open", () => {
    expect(maySignIn("stranger@else.com", { ...facts, mode: "open" })).toBe(true);
  });

  it("lets existing accounts and invited members in", () => {
    expect(maySignIn("stranger@else.com", { ...facts, known: true })).toBe(true);
  });

  it("lets the first account on a new copy in", () => {
    expect(maySignIn("stranger@else.com", { ...facts, firstAccount: true })).toBe(true);
  });

  it("matches allowed addresses and domains, ignoring case", () => {
    expect(maySignIn("Owner@Example.com", facts)).toBe(true);
    expect(maySignIn("front.desk@mysalon.com", facts)).toBe(true);
    expect(maySignIn("someone@notmysalon.com", facts)).toBe(false);
    expect(maySignIn("stranger@else.com", facts)).toBe(false);
  });

  it("ignores entries that aren't addresses or domains", () => {
    expect(allowList("nope, , @, owner@example.com")).toEqual(["owner@example.com"]);
    expect(onAllowList("a@b.com", [])).toBe(false);
  });
});
