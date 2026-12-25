import { afterAll, describe, expect, it } from "vitest";
import { READ_ONLY_DIGEST, BOOKS_LOCKED_DIGEST } from "./books-lock";
import { cleanPath, describeError, envelope, parseDsn, worthReporting } from "./error-report";
import { legalConfig } from "./legal";
import { isOperator, operatorEmails } from "./operator";
import { EXPECTED_SCHEMA_VERSION, migrationsBehind, schemaState } from "./schema-version";
import journal from "../../db/migrations/meta/_journal.json";
import { expectedSchemaVersion, waitForSchema } from "../../scripts/schema-check.mjs";
import { app, closePools, hasDb, newBusiness, owner } from "../../tests/helpers/db";

describe("is the database as far along as the code", () => {
  it("expects the newest migration, the same in the app and in the build", () => {
    expect(EXPECTED_SCHEMA_VERSION).toBe(journal.entries.at(-1)!.when);
    expect(expectedSchemaVersion()).toBe(EXPECTED_SCHEMA_VERSION);
  });
  it("lists migrations in order, each a day after the last, so newest is always last", () => {
    for (let i = 1; i < journal.entries.length; i++) expect(journal.entries[i]!.when, journal.entries[i]!.tag).toBeGreaterThan(journal.entries[i - 1]!.when);
  });
  it("says how far behind a database is", () => {
    expect(schemaState(EXPECTED_SCHEMA_VERSION)).toBe("ready");
    expect(schemaState(EXPECTED_SCHEMA_VERSION + 1)).toBe("ready");
    expect(schemaState(EXPECTED_SCHEMA_VERSION - 1)).toBe("behind");
    expect(migrationsBehind(EXPECTED_SCHEMA_VERSION)).toBe(0);
    expect(migrationsBehind(journal.entries.at(-3)!.when)).toBe(2);
    expect(migrationsBehind(0)).toBe(journal.entries.length);
  });
  it("waits for a database that catches up, and gives up on one that doesn't", async () => {
    const quiet = { log: () => {}, sleep: async () => {}, url: "postgres://unused", expected: 10 };
    let asked = 0;
    expect(await waitForSchema({ ...quiet, read: async () => (++asked < 3 ? 5 : 10) })).toBe("ready");
    expect(asked).toBe(3);
    expect(await waitForSchema({ ...quiet, waitSeconds: 0, read: async () => 5 })).toBe("behind");
    expect(await waitForSchema({ ...quiet, read: async () => { throw new Error("no route"); } })).toBe("unknown");
  });
});

describe("reporting failures", () => {
  it("reads a Sentry-style address", () => {
    expect(parseDsn("https://abc123@o1.ingest.example.io/42")).toEqual({ url: "https://o1.ingest.example.io/api/42/envelope/", key: "abc123" });
    expect(parseDsn("https://abc123@errors.example.test/prefix/7")).toEqual({ url: "https://errors.example.test/prefix/api/7/envelope/", key: "abc123" });
    for (const bad of [undefined, "", "not a url", "https://errors.example.test/7", "https://key@errors.example.test/", "ftp://key@errors.example.test/7"]) expect(parseDsn(bad)).toBeNull();
  });
  it("leaves out what a person is simply told, and the framework's own signals", () => {
    expect(worthReporting(new Error("boom"))).toBe(true);
    expect(worthReporting(Object.assign(new Error("x"), { digest: "1234567" }))).toBe(true);
    expect(worthReporting(Object.assign(new Error("x"), { digest: BOOKS_LOCKED_DIGEST }))).toBe(false);
    expect(worthReporting(Object.assign(new Error("x"), { digest: READ_ONLY_DIGEST }))).toBe(false);
    expect(worthReporting(Object.assign(new Error("x"), { digest: "NEXT_REDIRECT;replace;/signin;307;" }))).toBe(false);
    expect(worthReporting(Object.assign(new Error("x"), { digest: "NEXT_HTTP_ERROR_FALLBACK;404" }))).toBe(false);
  });
  it("never carries the query string, and names the route's pattern when it knows it", () => {
    expect(cleanPath("/b/1/payments?q=jane+doe#top")).toBe("/b/1/payments");
    const e = describeError(Object.assign(new TypeError("x is undefined"), { digest: "99" }), { path: "/b/1/payments?q=secret", method: "GET" }, { routeType: "render", routePath: "/b/[businessId]/payments" });
    expect(e).toMatchObject({ name: "TypeError", message: "x is undefined", digest: "99", path: "/b/[businessId]/payments", method: "GET", kind: "render" });
    expect(describeError("just a string", { path: "/x?y=1" }, {})).toMatchObject({ name: "Error", message: "just a string", path: "/x" });
  });
  it("writes a report in three lines, with nothing about who was signed in", () => {
    const e = describeError(new Error("boom"), { path: "/b/1", method: "POST" }, { routeType: "action" });
    const lines = envelope(e, { release: "abc", environment: "production", now: new Date("2026-12-24T00:00:00Z"), id: "00000000-0000-4000-8000-000000000000" }).trim().split("\n").map((l) => JSON.parse(l));
    expect(lines).toHaveLength(3);
    expect(lines[0]).toEqual({ event_id: "00000000000040008000000000000000", sent_at: "2026-12-24T00:00:00.000Z" });
    expect(lines[1]).toEqual({ type: "event" });
    expect(lines[2]).toMatchObject({ level: "error", release: "abc", environment: "production", transaction: "/b/1", exception: { values: [{ type: "Error", value: "boom" }] }, tags: { kind: "action", method: "POST" } });
    expect(Object.keys(lines[2])).not.toContain("user");
    expect(Object.keys(lines[2])).not.toContain("request");
  });
});

describe("who runs this copy", () => {
  it("is nobody unless named", () => {
    expect(operatorEmails({})).toEqual([]);
    expect(isOperator("owner@example.test", {})).toBe(false);
    expect(isOperator(null, { OPERATOR_EMAILS: "owner@example.test" })).toBe(false);
  });
  it("matches addresses whatever their capitals or separators", () => {
    const env = { OPERATOR_EMAILS: " Owner@Example.test, second@example.test;third@example.test  not-an-address" };
    expect(operatorEmails(env)).toEqual(["owner@example.test", "second@example.test", "third@example.test"]);
    expect(isOperator("OWNER@example.test", env)).toBe(true);
    expect(isOperator("someone@example.test", env)).toBe(false);
  });
});

describe("terms and privacy", () => {
  it("are published only when the copy says who runs it", () => {
    expect(legalConfig({})).toBeNull();
    expect(legalConfig({ LEGAL_OPERATOR_NAME: "Example Books LLC" })).toBeNull();
    expect(legalConfig({ LEGAL_OPERATOR_NAME: "Example Books LLC", LEGAL_CONTACT_EMAIL: "not-an-address" })).toBeNull();
    expect(legalConfig({ LEGAL_OPERATOR_NAME: "Example Books LLC", LEGAL_CONTACT_EMAIL: "hello@example.test", LEGAL_GOVERNING_LAW: "the State of Example" }))
      .toEqual({ operator: "Example Books LLC", contact: "hello@example.test", law: "the State of Example", effective: null });
  });
});

describe.skipIf(!hasDb)("the operator's page, in the database", () => {
  afterAll(closePools);
  it("answers the health check with the newest migration applied", async () => {
    expect(Number((await app().query("SELECT app.schema_version() AS v")).rows[0].v)).toBe(EXPECTED_SCHEMA_VERSION);
  });
  it("lists businesses with who owns them and how they stand, and finds them by name or owner", async () => {
    const biz = await newBusiness("Findable 100% (fake)");
    const email = (await owner().query("SELECT email::text FROM auth.users WHERE id = $1", [biz.ownerUserId])).rows[0].email as string;
    await app().query("SELECT app.billing_set_complimentary($1, true, 30)", [biz.businessId]);
    const byName = (await app().query("SELECT * FROM app.operator_businesses($1, 10, 0)", ["findable 100%"])).rows;
    expect(byName.map((r) => r.business_id)).toContain(biz.businessId);
    const row = byName.find((r) => r.business_id === biz.businessId)!;
    expect(row).toMatchObject({ name: "Findable 100% (fake)", owners: [email], members: "1", sample: false, complimentary: true, read_only: false, entries: "0", storage_bytes: "0" });
    // "%" and "_" are looked for as themselves, not as "anything".
    expect((await app().query("SELECT business_id FROM app.operator_businesses($1, 200, 0)", ["100_"])).rows.map((r) => r.business_id)).not.toContain(biz.businessId);
    expect((await app().query("SELECT business_id FROM app.operator_businesses($1, 10, 0)", [email.toUpperCase()])).rows).toEqual([{ business_id: biz.businessId }]);
    const totals = (await app().query("SELECT * FROM app.operator_totals()")).rows[0];
    expect(Number(totals.businesses)).toBeGreaterThan(0);
    expect(Number(totals.complimentary)).toBeGreaterThan(0);
    await app().query("SELECT app.billing_set_complimentary($1, false, 30)", [biz.businessId]);
    expect((await app().query("SELECT complimentary FROM app.billing_state($1, 30)", [biz.businessId])).rows[0].complimentary).toBe(false);
  });
  it("notes when a business last saved something, without searching its history", async () => {
    const biz = await newBusiness("Activity (fake)");
    const seen = async () => (await app().query("SELECT business_id, last_activity FROM app.operator_businesses($1, 200, 0)", ["Activity (fake)"])).rows.find((r) => r.business_id === biz.businessId) as { last_activity: Date | null } | undefined;
    const mine = async () => (await owner().query("SELECT last_at FROM business_activity WHERE business_id = $1", [biz.businessId])).rows[0]?.last_at as Date | undefined;
    expect(await mine()).toBeUndefined();
    await app().query("SELECT app.note_activity($1)", [biz.businessId]);
    const first = await mine();
    expect(first).toBeInstanceOf(Date);
    expect((await seen())?.last_activity).toBeInstanceOf(Date);
    // Noted again straight away, it stays as it was; once it's a while old, it moves on.
    await app().query("SELECT app.note_activity($1)", [biz.businessId]);
    expect((await mine())!.getTime()).toBe(first!.getTime());
    await owner().query("UPDATE business_activity SET last_at = now() - interval '1 day' WHERE business_id = $1", [biz.businessId]);
    await app().query("SELECT app.note_activity($1)", [biz.businessId]);
    expect(Date.now() - (await mine())!.getTime()).toBeLessThan(60_000);
    // A business that doesn't exist is ignored, and the table is closed to the app's own login.
    await app().query("SELECT app.note_activity('00000000-0000-4000-8000-000000000000')");
    await expect(app().query("SELECT * FROM business_activity")).rejects.toThrow(/permission denied/);
  });
  it("keeps failures, counting a repeat within the hour once", async () => {
    const message = `Error: test failure ${Math.random()}`;
    for (let i = 0; i < 3; i++) await app().query("SELECT app.report_error($1, $2, $3, $4, $5)", ["d1", message, "/b/[businessId]/x", "GET", "render"]);
    await app().query("SELECT app.report_error(NULL, $1, '/elsewhere', 'POST', 'action')", [message]);
    const rows = (await app().query("SELECT seen, path, digest FROM app.operator_errors(200)")).rows.filter((r) => r.path === "/b/[businessId]/x" || r.path === "/elsewhere");
    const mine = (await owner().query("SELECT seen, path FROM app_errors WHERE message = $1 ORDER BY path", [message])).rows;
    expect(mine).toEqual([{ seen: 3, path: "/b/[businessId]/x" }, { seen: 1, path: "/elsewhere" }]);
    expect(rows.length).toBeGreaterThanOrEqual(2);
    await expect(app().query("SELECT * FROM app_errors")).rejects.toThrow(/permission denied/);
  });
});
