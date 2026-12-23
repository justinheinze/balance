import { afterAll, describe, expect, it } from "vitest";
import { randomBytes, randomUUID } from "node:crypto";
import { manualAdapter } from "@/adapters/manual";
import {
  checkAuthorizeRequest, createPersonalToken, GrantError, grantForToken, issueCode, listGrants, OAuthError, registerClient, revokeGrant, s256,
  tokenRequest, validRedirectUri, type AuthorizeRequest,
} from "./grants";
import { PROMPTS, SERVER_INFO, TOOLS, type McpCtx } from "./mcp";
import { handleRpc } from "./mcp/server";
import { clientCode } from "./redact";
import { Ledger, manualConnection, type Actor } from "./ledger";
import { addMember } from "./members";
import type { Role } from "./roles";
import { app, closePools, hasDb, newBusiness, owner } from "../../tests/helpers/db";

const REDIRECT = "https://assistant.example.test/callback";
const verifier = () => randomBytes(32).toString("base64url");

describe("redirect URIs", () => {
  it("allows https, loopback http and app schemes, and nothing else", () => {
    expect(validRedirectUri(REDIRECT)).toBe(true);
    expect(validRedirectUri("http://127.0.0.1:33418/cb")).toBe(true);
    expect(validRedirectUri("http://localhost/cb")).toBe(true);
    expect(validRedirectUri("com.example.app:/oauth")).toBe(true);
    expect(validRedirectUri("http://evil.example.test/cb")).toBe(false);
    expect(validRedirectUri("javascript:alert(1)")).toBe(false);
    expect(validRedirectUri("https://a.example.test/cb#frag")).toBe(false);
  });
});

describe.skipIf(!hasDb)("assistant grants and MCP", () => {
  afterAll(closePools);

  async function setup() {
    const biz = await newBusiness();
    const ledger = new Ledger(app());
    const me: Actor = { userId: biz.ownerUserId, businessId: biz.businessId };
    const memberAs = async (role: Exclude<Role, "owner">): Promise<Actor> => {
      const email = `${role}-${randomUUID()}@example.test`;
      await ledger.tx(me, (db) => addMember(db, biz.businessId, email, role));
      const id = (await owner().query("SELECT id FROM auth.users WHERE email = $1", [email])).rows[0].id as string;
      return { userId: id, businessId: biz.businessId };
    };
    return { biz, ledger, me, memberAs };
  }

  /** Calls the MCP server as a member, the way /api/mcp does. */
  const rpc = (ledger: Ledger, scope: McpCtx["scope"]) => async (who: Actor, role: Role, method: string, params: Record<string, unknown> = {}) => {
    const ctx: McpCtx = {
      businessId: who.businessId, userId: who.userId, role, scope, ledger, db: null,
      grantId: (await ledger.tx(who, (db) => createPersonalToken(db, who, `test ${randomUUID().slice(0, 8)}`))).id,
      entry: { adapter: manualAdapter, connection: manualConnection(who.businessId) },
      inboxOptions: async () => ({ bank: true, deposits: true }),
    };
    return handleRpc({ jsonrpc: "2.0", id: 1, method, params }, SERVER_INFO, TOOLS, async () => ctx,
      (c, fn) => ledger.tx(who, (db) => fn({ ...c, db })), PROMPTS) as Promise<{ result: any; error?: any }>;
  };

  async function authorize(ledger: Ledger, who: Actor, v = verifier()) {
    const client = await registerClient(app(), { client_name: "Test assistant", redirect_uris: [REDIRECT] });
    const check = await checkAuthorizeRequest(app(), {
      client_id: client.id, redirect_uri: REDIRECT, response_type: "code", code_challenge: s256(v), code_challenge_method: "S256", state: "xyz",
    });
    if (!("ok" in check)) throw new Error("expected ok");
    const code = await ledger.tx(who, (db) => issueCode(db, who, check.ok));
    return { client, req: check.ok as AuthorizeRequest, code, v };
  }

  it("runs the whole OAuth flow: one-time code, PKCE, refresh that rotates", async () => {
    const { ledger, me } = await setup();
    const { client, code, v } = await authorize(ledger, me);
    const base = { grant_type: "authorization_code", client_id: client.id, redirect_uri: REDIRECT, code };

    // A wrong verifier fails and spends the code.
    await expect(tokenRequest(app(), { ...base, code_verifier: verifier() })).rejects.toThrow(OAuthError);
    await expect(tokenRequest(app(), { ...base, code_verifier: v })).rejects.toThrow(/invalid, expired or already used/);

    const again = await authorize(ledger, me);
    const t = await tokenRequest(app(), { ...base, client_id: again.client.id, code: again.code, code_verifier: again.v });
    expect(t.access_token).toMatch(/^bal_at_/);
    const g = await grantForToken(app(), t.access_token);
    // No scope in the request means everything offered; issueCode was given the requested scope.
    expect(g).toMatchObject({ actor: me, role: "owner", scope: "read write", name: "Test assistant" });

    const r = await tokenRequest(app(), { grant_type: "refresh_token", client_id: again.client.id, refresh_token: t.refresh_token });
    expect(await grantForToken(app(), t.access_token)).toBeNull();
    expect(await grantForToken(app(), r.access_token)).not.toBeNull();
    await expect(tokenRequest(app(), { grant_type: "refresh_token", client_id: again.client.id, refresh_token: t.refresh_token })).rejects.toThrow(OAuthError);
  });

  it("refuses an unknown redirect URI and sends other errors back to the client", async () => {
    const client = await registerClient(app(), { client_name: "X", redirect_uris: [REDIRECT] });
    await expect(checkAuthorizeRequest(app(), { client_id: client.id, redirect_uri: "https://other.example.test/cb" })).rejects.toThrow(GrantError);
    const res = await checkAuthorizeRequest(app(), { client_id: client.id, redirect_uri: REDIRECT, response_type: "code", state: "s1" });
    expect("redirect" in res && res.redirect).toMatch(/^https:\/\/assistant\.example\.test\/callback\?error=invalid_request.*state=s1/);
  });

  it("lets owners, bookkeepers and accountants connect, but not front desk staff", async () => {
    const { ledger, memberAs } = await setup();
    const staff = await memberAs("staff");
    await expect(authorize(ledger, staff)).rejects.toThrow(GrantError);
    await expect(ledger.tx(staff, (db) => createPersonalToken(db, staff, "script"))).rejects.toThrow(GrantError);
    const acct = await memberAs("accountant");
    const { token } = await ledger.tx(acct, (db) => createPersonalToken(db, acct, "Year-end script"));
    expect((await grantForToken(app(), token))?.role).toBe("accountant");
  });

  it("stops a token when it is revoked or the member loses access", async () => {
    const { ledger, me, memberAs } = await setup();
    const bk = await memberAs("bookkeeper");
    const mine = await ledger.tx(me, (db) => createPersonalToken(db, me, "Owner script"));
    const theirs = await ledger.tx(bk, (db) => createPersonalToken(db, bk, "Bookkeeper script"));
    // The owner sees every grant; a bookkeeper only their own.
    expect((await ledger.tx(me, (db) => listGrants(db, me.businessId))).map((g) => g.name).sort()).toEqual(["Bookkeeper script", "Owner script"]);
    expect((await ledger.tx(bk, (db) => listGrants(db, me.businessId))).map((g) => g.name)).toEqual(["Bookkeeper script"]);
    await expect(ledger.tx(bk, (db) => revokeGrant(db, bk, mine.id))).rejects.toThrow(GrantError);

    await owner().query("UPDATE memberships SET revoked_at = now() WHERE user_id = $1", [bk.userId]);
    expect(await grantForToken(app(), theirs.token)).toBeNull();
    await ledger.tx(me, (db) => revokeGrant(db, me, mine.id));
    expect(await grantForToken(app(), mine.token)).toBeNull();
    // Only hashes are stored.
    const raw = (await owner().query("SELECT access_hash FROM assistant_grants WHERE id = $1", [mine.id])).rows[0].access_hash as Buffer;
    expect(raw.toString("latin1")).not.toContain(mine.token);
  });

  it("serves read tools as the member, with client names replaced by codes", async () => {
    const { ledger, me, memberAs, biz } = await setup();
    const conn = manualConnection(biz.businessId);
    const inputs = await manualAdapter.handleWebhook!({ headers: {}, authenticatedUserId: me.userId, body: {
      entryType: "payment", entryId: randomUUID(), occurredAt: "2026-11-02T10:00:00-06:00", client: { name: "Ivy Example" },
      lines: [{ kind: "service", amountMinor: 12000 }], tenders: [{ tender: "card", amountMinor: 12000 }],
    } }, conn);
    expect((await ledger.ingest(me, manualAdapter, conn, inputs)).failed).toEqual([]);
    const partyId = (await owner().query("SELECT id FROM parties WHERE business_id = $1 AND type = 'client'", [biz.businessId])).rows[0].id as string;

    const run = rpc(ledger, "read");

    const init = await run(me, "owner", "initialize", { protocolVersion: "2025-06-18" });
    expect(init.result.protocolVersion).toBe("2025-06-18");
    const names = (r: { result: any }) => r.result.tools.map((t: { name: string }) => t.name);
    expect(names(await run(me, "owner", "tools/list"))).toContain("get_review_inbox");
    const acct = await memberAs("accountant");
    expect(names(await run(acct, "accountant", "tools/list"))).not.toContain("get_review_inbox");

    const found = await run(me, "owner", "tools/call", { name: "find_client", arguments: { name: "ivy" } });
    expect(found.result.structuredContent).toEqual({ matches: [{ client: clientCode(partyId), exactName: false }] });

    const pays = await run(acct, "accountant", "tools/call", { name: "list_payments", arguments: { period: "2026-11", client: clientCode(partyId) } });
    const text = JSON.stringify(pays.result);
    expect(text).not.toContain("Ivy");
    expect(pays.result.structuredContent.payments).toMatchObject([{ client: clientCode(partyId), gross: "120.00", refunded: "0.00" }]);

    const pnl = await run(acct, "accountant", "tools/call", { name: "get_profit_and_loss", arguments: { period: "2026-11" } });
    expect(pnl.result.structuredContent.totals.income).toBe("120.00");

    const bad = await run(me, "owner", "tools/call", { name: "get_profit_and_loss", arguments: { from: "2026-11-01" } });
    expect(bad.result.isError).toBe(true);
  });

  it("records only with the write scope, lists each change, and undoes it", async () => {
    const { ledger, me, memberAs, biz } = await setup();
    const cats = (await owner().query("SELECT id, name FROM categories WHERE business_id = $1 AND type = 'expense' AND archived_at IS NULL ORDER BY sort_order, name LIMIT 2", [biz.businessId])).rows;
    const names = (r: { result: any }) => r.result.tools.map((t: { name: string }) => t.name);
    expect(names(await rpc(ledger, "read")(me, "owner", "tools/list"))).not.toContain("record_expense");
    const write = rpc(ledger, "read write");
    expect(names(await write(me, "owner", "tools/list"))).toEqual(expect.arrayContaining(["record_expense", "record_payment", "set_category", "undo_change"]));
    const acct = await memberAs("accountant");
    expect(names(await write(acct, "accountant", "tools/list"))).not.toContain("record_expense");
    await expect(ledger.tx(acct, (db) => createPersonalToken(db, acct, "x", "read write"))).rejects.toThrow(/can't let an assistant record/);

    // One connection: record, recategorize, undo both.
    const grantId = (await ledger.tx(me, (db) => createPersonalToken(db, me, "Writer", "read write"))).id;
    const ctx: McpCtx = {
      businessId: me.businessId, userId: me.userId, role: "owner", scope: "read write", ledger, db: null, grantId,
      entry: { adapter: manualAdapter, connection: manualConnection(me.businessId) }, inboxOptions: async () => ({ bank: true, deposits: true }),
    };
    const call = async (name: string, args: Record<string, unknown>) => (await handleRpc(
      { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }, SERVER_INFO, TOOLS, async () => ctx,
      (c, fn) => ledger.tx(me, async (db) => { await db.query("SELECT set_config('app.via', $1, true)", [`assistant:${grantId}`]); return fn({ ...c, db }); }),
    ) as { result: any }).result;

    const rec = await call("record_expense", { date: "2026-11-05", vendor: "Spotless Linen", amount: "84.20", category_id: cats[0].id });
    expect(rec.isError).toBeUndefined();
    const { change_id, expense_id } = rec.structuredContent;
    const got = await call("get_entry", { type: "expense", id: expense_id });
    expect(got.content[0].text).toContain("Spotless");
    const entry = got.structuredContent;
    expect(entry).toMatchObject({ vendor: "Spotless Linen", amount: "84.20", lines: [{ categoryId: cats[0].id, amount: "84.20" }] });
    const lineId = entry.lines[0].id;
    const recatRes = await call("set_category", { line_type: "expense_line", line_id: lineId, category_id: cats[1].id });
    expect(recatRes.content[0].text).not.toMatch(/^(Invalid|Your|No |That|Choose)/);
    const recat = recatRes.structuredContent;

    const listed = (await call("list_my_changes", {})).structuredContent.changes;
    expect(listed.map((x: { tool: string }) => x.tool)).toEqual(["set_category", "record_expense"]);
    const via = (await owner().query("SELECT DISTINCT via FROM audit_log WHERE business_id = $1 AND table_name = 'assistant_changes'", [me.businessId])).rows;
    expect(via).toEqual([{ via: `assistant:${grantId}` }]);

    await call("undo_change", { change_id: recat.change_id });
    expect((await call("get_entry", { type: "expense", id: expense_id })).structuredContent.lines[0].categoryId).toBe(cats[0].id);
    await call("undo_change", { change_id });
    expect((await call("get_entry", { type: "expense", id: expense_id })).structuredContent.voided).toBe(true);
    expect((await call("undo_change", { change_id })).isError).toBe(true);

    // A retry with the same request_id (new vendor the first time, known vendor the second) is one expense and one change.
    const once = { date: "2026-11-07", vendor: "Retry Linen", amount: "12.34", category_id: cats[0].id, request_id: "7b0e9c1e-5d0a-4c7e-9a43-2f1d6c8b9a10" };
    const first = (await call("record_expense", once)).structuredContent;
    const second = await call("record_expense", once);
    expect(second.isError).toBeUndefined();
    expect(second.structuredContent).toMatchObject({ change_id: first.change_id, expense_id: first.expense_id });
    expect((await call("record_expense", once)).structuredContent.change_id).toBe(first.change_id);
    const retried = (await owner().query("SELECT count(*)::int AS n FROM assistant_changes WHERE target_id = $1", [first.expense_id])).rows[0].n;
    expect(retried).toBe(1);

    // A new client's name goes in, but never comes back out.
    const pay = await call("record_payment", { when: "2026-11-06T15:30", new_client_name: "Rowan Sample", lines: [{ kind: "service", amount: "95" }], paid_by: "card" });
    expect(JSON.stringify(pay)).not.toContain("Rowan");
    expect(pay.structuredContent.total).toBe("95.00");
    const p = (await call("get_entry", { type: "payment", id: pay.structuredContent.payment_id })).structuredContent;
    expect(p.client).toMatch(/^Client [0-9A-F]{4}$/);
    expect(JSON.stringify(p)).not.toContain("Rowan");
  });

  it("offers prompts by scope and fills them in", async () => {
    const { ledger, me } = await setup();
    const promptNames = (r: { result: any }) => r.result.prompts.map((x: { name: string }) => x.name);
    expect(promptNames(await rpc(ledger, "read")(me, "owner", "prompts/list"))).not.toContain("sort_bank_lines");
    expect(promptNames(await rpc(ledger, "read write")(me, "owner", "prompts/list"))).toContain("sort_bank_lines");
    const got = await rpc(ledger, "read")(me, "owner", "prompts/get", { name: "month_end_review", arguments: { period: "2026-11" } });
    expect(got.result.messages[0].content.text).toContain("get_profit_and_loss for 2026-11");
    expect((await rpc(ledger, "read")(me, "owner", "prompts/get", { name: "preparer_summary" })).error.code).toBe(-32602);
  });

  it("counts rate-limit hits per window", async () => {
    const key = `test:${randomUUID()}`;
    const hit = async () => (await app().query("SELECT app.rate_limit_hit($1, 60, 2) AS ok", [key])).rows[0].ok;
    expect([await hit(), await hit(), await hit()]).toEqual([true, true, false]);
  });
});
