// Assistants connected to a business: OAuth clients, authorization codes and
// grants. A grant lets one assistant act as one member in one business, with
// that member's role, so row-level security still decides what it can see.
// Only the SHA-256 of a token or code is stored; the token itself is shown
// once, when it is made.

import { createHash, randomBytes } from "node:crypto";
import type pg from "pg";
import type { Actor } from "./ledger";
import type { Role } from "./roles";

/** A pool or a client: the token endpoints run without a transaction. */
type Db = Pick<pg.ClientBase, "query">;

export class GrantError extends Error {}

/** OAuth error codes from RFC 6749, for the token and registration endpoints. */
export class OAuthError extends Error {
  constructor(readonly code: "invalid_request" | "invalid_grant" | "invalid_client" | "unsupported_grant_type" | "invalid_client_metadata" | "invalid_redirect_uri" | "invalid_scope", message: string) {
    super(message);
  }
}

/** A grant reads, or reads and records. Recording needs an owner or bookkeeper role. */
export const SCOPES = ["read", "read write"] as const;
export type Scope = (typeof SCOPES)[number];
export const canWrite = (scope: Scope) => scope === "read write";
/** Roles that may let an assistant record. */
export const WRITE_ROLES: readonly Role[] = ["owner", "bookkeeper"];
/** Roles that may connect an assistant: everyone who can read the books. */
export const ASSISTANT_ROLES: readonly Role[] = ["owner", "bookkeeper", "accountant"];

export const ACCESS_TOKEN_SECONDS = 3600;
const TOKEN = /^bal_[a-z]{2}_[A-Za-z0-9_-]{43}$/;
/** The key in a receipt upload address (see mcp/receipt-tools.ts). */
export const UPLOAD_TOKEN = /^bal_ru_[A-Za-z0-9_-]{43}$/;

export const sha256 = (s: string) => createHash("sha256").update(s).digest();
const random = () => randomBytes(32).toString("base64url");

/** bal_at_… (OAuth access), bal_rt_… (refresh), bal_pt_… (personal), bal_ac_… (authorization code), bal_ru_… (one receipt upload). */
export function newToken(kind: "at" | "rt" | "pt" | "ac" | "ru"): string {
  return `bal_${kind}_${random()}`;
}
export const tokenHint = (t: string) => t.slice(-4);

/** The S256 PKCE challenge for a verifier (RFC 7636). */
export function s256(verifier: string): string {
  return createHash("sha256").update(verifier).digest("base64url");
}
const VERIFIER = /^[A-Za-z0-9._~-]{43,128}$/;
const CHALLENGE = /^[A-Za-z0-9_-]{43}$/;

// ---------------------------------------------------------------------------
// Clients (dynamic registration, RFC 7591)
// ---------------------------------------------------------------------------

export interface OAuthClient {
  id: string;
  name: string;
  redirectUris: string[];
}

/**
 * A redirect URI two pans will send codes to: https anywhere, http only on this
 * computer (loopback, for desktop apps), or an app's own scheme such as
 * com.example.app:/callback (RFC 8252). No fragments.
 */
export function validRedirectUri(raw: string): boolean {
  if (raw.length > 400) return false;
  let u: URL;
  try { u = new URL(raw); } catch { return false; }
  if (u.hash || u.username || u.password) return false;
  if (u.protocol === "https:") return true;
  if (u.protocol === "http:") return ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname);
  // Private-use schemes must look like a reversed domain, so they can't be javascript:, data: and so on.
  return /^[a-z][a-z0-9+-]*(\.[a-z0-9+-]+)+:$/.test(u.protocol);
}

export async function registerClient(db: Db, meta: { client_name?: unknown; redirect_uris?: unknown }): Promise<OAuthClient> {
  const uris = meta.redirect_uris;
  if (!Array.isArray(uris) || uris.length < 1 || uris.length > 5 || !uris.every((u) => typeof u === "string"))
    throw new OAuthError("invalid_redirect_uri", "Give between one and five redirect URIs.");
  const bad = uris.find((u) => !validRedirectUri(u));
  if (bad) throw new OAuthError("invalid_redirect_uri", `This redirect URI isn't allowed: ${bad.slice(0, 100)}`);
  const name = typeof meta.client_name === "string" && meta.client_name.trim()
    ? meta.client_name.trim().replace(/\s+/g, " ").slice(0, 80)
    : "Assistant";
  const id = randomBytes(18).toString("base64url");
  await db.query("INSERT INTO oauth_clients (id, name, redirect_uris) VALUES ($1, $2, $3)", [id, name, uris]);
  return { id, name, redirectUris: uris };
}

export async function getClient(db: Db, id: string): Promise<OAuthClient | null> {
  if (!/^[A-Za-z0-9_-]{22,64}$/.test(id)) return null;
  const r = (await db.query("SELECT id, name, redirect_uris FROM oauth_clients WHERE id = $1", [id])).rows[0];
  return r ? { id: r.id, name: r.name, redirectUris: r.redirect_uris } : null;
}

// ---------------------------------------------------------------------------
// Authorization request and code
// ---------------------------------------------------------------------------

export interface AuthorizeRequest {
  client: OAuthClient;
  redirectUri: string;
  state: string | null;
  codeChallenge: string;
  /** What the assistant asked for; the person can lower it to read. */
  scope: Scope;
}

/**
 * Checks an authorization request. Returns `redirect` when the error can be sent
 * back to the client, or throws when the client or redirect URI can't be trusted
 * (then the error must be shown to the person instead).
 */
export async function checkAuthorizeRequest(
  db: Db,
  q: Record<string, string | undefined>,
): Promise<{ ok: AuthorizeRequest } | { redirect: string }> {
  const client = q.client_id ? await getClient(db, q.client_id) : null;
  if (!client) throw new GrantError("This assistant isn't registered with two pans. Try connecting again from the assistant.");
  const redirectUri = q.redirect_uri ?? (client.redirectUris.length === 1 ? client.redirectUris[0]! : "");
  if (!client.redirectUris.includes(redirectUri)) throw new GrantError("The assistant sent an address two pans doesn't recognize, so it won't be sent your code.");
  const back = (error: string, description: string) => {
    const u = new URL(redirectUri);
    u.searchParams.set("error", error);
    u.searchParams.set("error_description", description);
    if (q.state) u.searchParams.set("state", q.state);
    return { redirect: u.toString() };
  };
  if (q.response_type !== "code") return back("unsupported_response_type", "Only the code flow is supported.");
  if (q.code_challenge_method !== "S256" || !q.code_challenge || !CHALLENGE.test(q.code_challenge))
    return back("invalid_request", "PKCE with S256 is required.");
  // No scope asked for means everything two pans offers; the person decides on the consent screen.
  const scopes = (q.scope ?? "read write").split(" ").filter(Boolean);
  if (!scopes.every((s) => s === "read" || s === "write")) return back("invalid_scope", "two pans offers the read and write scopes.");
  const scope: Scope = scopes.includes("write") ? "read write" : "read";
  return { ok: { client, redirectUri, state: q.state ?? null, codeChallenge: q.code_challenge, scope } };
}

/** Issues a one-time code for the member who said yes. Runs as that member, in the business they picked. */
export async function issueCode(db: Db, actor: Actor, req: AuthorizeRequest, scope: Scope = req.scope): Promise<string> {
  if (canWrite(scope) && !canWrite(req.scope)) throw new GrantError("The assistant didn't ask to record.");
  const code = newToken("ac");
  try {
    await db.query(
      "INSERT INTO oauth_codes (code_hash, client_id, business_id, user_id, redirect_uri, code_challenge, scope) VALUES ($1, $2, $3, $4, $5, $6, $7)",
      [sha256(code), req.client.id, actor.businessId, actor.userId, req.redirectUri, req.codeChallenge, scope],
    );
  } catch (e) {
    if ((e as { code?: string }).code === "42501")
      throw new GrantError(canWrite(scope) ? "Your role in this business can't let an assistant record." : "Your role in this business can't connect an assistant.");
    throw e;
  }
  return code;
}

/** Where to send the person after they answer. */
export function codeRedirect(req: AuthorizeRequest, code: string | null): string {
  const u = new URL(req.redirectUri);
  if (code) u.searchParams.set("code", code);
  else {
    u.searchParams.set("error", "access_denied");
    u.searchParams.set("error_description", "The person declined.");
  }
  if (req.state) u.searchParams.set("state", req.state);
  return u.toString();
}

// ---------------------------------------------------------------------------
// Token endpoint
// ---------------------------------------------------------------------------

export interface TokenResponse {
  access_token: string;
  token_type: "Bearer";
  expires_in: number;
  refresh_token: string;
  scope: string;
}

const tokens = () => {
  const access = newToken("at");
  const refresh = newToken("rt");
  return { access, refresh };
};

/** Handles a token request (form fields). Runs with no signed-in user. */
export async function tokenRequest(db: Db, f: Record<string, string | undefined>): Promise<TokenResponse> {
  const clientId = f.client_id ?? "";
  if (!(await getClient(db, clientId))) throw new OAuthError("invalid_client", "Unknown client.");
  const { access, refresh } = tokens();
  let granted: { grant_id: string; scope: Scope } | undefined;
  if (f.grant_type === "authorization_code") {
    if (!f.code || !f.redirect_uri || !f.code_verifier) throw new OAuthError("invalid_request", "code, redirect_uri and code_verifier are required.");
    if (!VERIFIER.test(f.code_verifier)) throw new OAuthError("invalid_grant", "The code verifier is malformed.");
    granted = (await db.query("SELECT * FROM app.redeem_oauth_code($1, $2, $3, $4, $5, $6, $7)", [
      sha256(f.code), clientId, f.redirect_uri, s256(f.code_verifier), sha256(access), sha256(refresh), tokenHint(access),
    ])).rows[0];
  } else if (f.grant_type === "refresh_token") {
    if (!f.refresh_token || !TOKEN.test(f.refresh_token)) throw new OAuthError("invalid_request", "refresh_token is required.");
    granted = (await db.query("SELECT * FROM app.refresh_assistant_grant($1, $2, $3, $4, $5)", [
      sha256(f.refresh_token), clientId, sha256(access), sha256(refresh), tokenHint(access),
    ])).rows[0];
  } else {
    throw new OAuthError("unsupported_grant_type", "Use authorization_code or refresh_token.");
  }
  if (!granted?.grant_id) throw new OAuthError("invalid_grant", "The code or refresh token is invalid, expired or already used.");
  const scope = canWrite(granted.scope) ? "read write" : "read";
  return { access_token: access, token_type: "Bearer", expires_in: ACCESS_TOKEN_SECONDS, refresh_token: refresh, scope };
}

// ---------------------------------------------------------------------------
// Using a grant
// ---------------------------------------------------------------------------

export interface AssistantGrant {
  grantId: string;
  actor: Actor;
  role: Role;
  scope: Scope;
  name: string;
}

/** The live grant behind a bearer token, or null. Runs with no signed-in user. */
export async function grantForToken(db: Db, token: string): Promise<AssistantGrant | null> {
  if (!TOKEN.test(token) || !(token.startsWith("bal_at_") || token.startsWith("bal_pt_"))) return null;
  const r = (await db.query("SELECT * FROM app.assistant_grant_for($1)", [sha256(token)])).rows[0];
  if (!r) return null;
  return { grantId: r.grant_id, actor: { userId: r.user_id, businessId: r.business_id }, role: r.role, scope: r.scope, name: r.name };
}

// ---------------------------------------------------------------------------
// Settings: personal tokens, the list, revoking
// ---------------------------------------------------------------------------

export interface GrantRow {
  id: string;
  kind: "oauth" | "token";
  name: string;
  scope: Scope;
  hint: string;
  userId: string;
  userEmail: string;
  createdAt: Date;
  lastUsedAt: Date | null;
}

/** A personal access token for headless use. The token is returned once and never stored. */
export async function createPersonalToken(db: Db, actor: Actor, name: string, scope: Scope = "read"): Promise<{ id: string; token: string }> {
  const clean = name.trim().replace(/\s+/g, " ");
  if (!clean || clean.length > 80) throw new GrantError("Give the token a name of up to 80 characters, such as the script it's for.");
  const token = newToken("pt");
  try {
    const { rows } = await db.query(
      "INSERT INTO assistant_grants (business_id, user_id, kind, name, scope, access_hash, hint) VALUES ($1, $2, 'token', $3, $4, $5, $6) RETURNING id",
      [actor.businessId, actor.userId, clean, scope, sha256(token), tokenHint(token)],
    );
    return { id: rows[0].id, token };
  } catch (e) {
    if ((e as { code?: string }).code === "42501")
      throw new GrantError(canWrite(scope) ? "Your role in this business can't let an assistant record." : "Your role in this business can't connect an assistant.");
    throw e;
  }
}

/** Live grants: your own, or every one in the business for the owner (RLS decides). */
export async function listGrants(db: Db, businessId: string): Promise<GrantRow[]> {
  const { rows } = await db.query(
    `SELECT g.id, g.kind, g.name, g.scope, g.hint, g.user_id, u.email, g.created_at, g.last_used_at
       FROM assistant_grants g JOIN auth.users u ON u.id = g.user_id
      WHERE g.business_id = $1 AND g.revoked_at IS NULL
      ORDER BY g.created_at DESC`,
    [businessId],
  );
  return rows.map((r) => ({
    id: r.id, kind: r.kind, name: r.name, scope: r.scope, hint: r.hint, userId: r.user_id, userEmail: r.email, createdAt: r.created_at, lastUsedAt: r.last_used_at,
  }));
}

export async function revokeGrant(db: Db, actor: Actor, grantId: string): Promise<void> {
  const { rowCount } = await db.query(
    "UPDATE assistant_grants SET revoked_at = now(), revoked_by = $3 WHERE id = $1 AND business_id = $2 AND revoked_at IS NULL",
    [grantId, actor.businessId, actor.userId],
  );
  if (!rowCount) throw new GrantError("That connection is already gone, or isn't yours to remove.");
}
