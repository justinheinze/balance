import { describe, expect, it } from "vitest";
import { signInMethods } from "./signin-methods";

const prod = { NODE_ENV: "production" };

describe("signInMethods", () => {
  it("offers Google only when both its settings are there", () => {
    expect(signInMethods({ ...prod, AUTH_GOOGLE_ID: "id", AUTH_GOOGLE_SECRET: "s" }).google).toBe(true);
    expect(signInMethods({ ...prod, AUTH_GOOGLE_ID: "id" }).google).toBe(false);
    expect(signInMethods({ ...prod, AUTH_GOOGLE_ID: " ", AUTH_GOOGLE_SECRET: "s" }).google).toBe(false);
  });

  it("emails links when there's a Resend key, with or without Google", () => {
    expect(signInMethods({ ...prod, AUTH_RESEND_KEY: "re_x" })).toEqual({ google: false, email: true, emailInLogs: false });
    expect(signInMethods({ ...prod, AUTH_RESEND_KEY: "re_x", AUTH_GOOGLE_ID: "id", AUTH_GOOGLE_SECRET: "s" }))
      .toEqual({ google: true, email: true, emailInLogs: false });
  });

  it("Google alone turns email links off, even with links in the log asked for", () => {
    expect(signInMethods({ ...prod, AUTH_GOOGLE_ID: "id", AUTH_GOOGLE_SECRET: "s", SIGNIN_LINK_IN_LOGS: "on" }))
      .toEqual({ google: true, email: false, emailInLogs: false });
  });

  it("with neither, prints links in the log in development or when asked", () => {
    expect(signInMethods({ NODE_ENV: "development" })).toEqual({ google: false, email: true, emailInLogs: true });
    expect(signInMethods({ ...prod, SIGNIN_LINK_IN_LOGS: "on" })).toEqual({ google: false, email: true, emailInLogs: true });
  });

  it("with nothing set in production, offers no way in", () => {
    expect(signInMethods(prod)).toEqual({ google: false, email: false, emailInLogs: false });
  });
});
