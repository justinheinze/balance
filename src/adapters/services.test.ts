import { describe, expect, it } from "vitest";
import { dataHandlers } from "./services";

describe("the privacy page's list of outside services", () => {
  it("names the services this copy is set up with, and no others", () => {
    expect(dataHandlers({})).toEqual([]);
    const names = (env: Record<string, string>, billing = false) => dataHandlers(env, { billing }).map((h) => h.name);
    expect(names({ VERCEL: "1", DATABASE_URL: "postgres://u:p@ep-fake-123.us-east-2.aws.neon.tech/db", AUTH_RESEND_KEY: "re_fake" }, true)).toEqual(["Vercel", "Neon", "Resend", "Stripe"]);
    expect(names({ DATABASE_URL: "postgres://u:p@db.internal:5432/db", AUTH_GOOGLE_ID: "id" })).toEqual([]);
    expect(names({ AUTH_GOOGLE_ID: "id", AUTH_GOOGLE_SECRET: "s", PLAID_CLIENT_ID: "c", PLAID_SECRET: "s", BLOB_READ_WRITE_TOKEN: "t" })).toEqual(["Vercel Blob", "Google", "Plaid"]);
    expect(names({ ERROR_REPORT_DSN: "https://k@errors.example.test/1", LEGAL_OTHER_SERVICES: "Example Mail: Sends our newsletters; Bare" }))
      .toEqual(["Error reporting (errors.example.test)", "Example Mail", "Bare"]);
  });
});
