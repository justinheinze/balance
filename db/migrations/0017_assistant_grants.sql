-- Phase 4, PR 2: assistants that connect to Balance over MCP.
--
-- An assistant acts as one member in one business, never more than that
-- member's role allows (row-level security still applies, because every MCP
-- call runs as the member). Grants come two ways:
--   * OAuth 2.1 with PKCE, for assistant apps that sign in through a browser;
--   * a personal access token, for scripts and headless agents.
-- Only the SHA-256 of each token and code is stored. Revoking a grant, or the
-- member losing access to the business, stops it at once.

-- ---------------------------------------------------------------------------
-- 1. OAuth clients (dynamic client registration). Public clients only: no
--    client secret, PKCE is required. They hold no business data, so access is
--    by grant, not RLS.
-- ---------------------------------------------------------------------------
CREATE TABLE oauth_clients (
  id             text PRIMARY KEY CHECK (id ~ '^[A-Za-z0-9_-]{22,64}$'),
  name           text NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  redirect_uris  text[] NOT NULL CHECK (cardinality(redirect_uris) BETWEEN 1 AND 5),
  created_at     timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT ON oauth_clients TO ledger_app;

-- ---------------------------------------------------------------------------
-- 2. Grants
-- ---------------------------------------------------------------------------
CREATE TABLE assistant_grants (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id        uuid NOT NULL REFERENCES businesses(id),
  user_id            uuid NOT NULL REFERENCES auth.users(id) DEFAULT app.current_user_id(),
  kind               text NOT NULL CHECK (kind IN ('oauth', 'token')),
  client_id          text REFERENCES oauth_clients(id),
  CHECK ((kind = 'oauth') = (client_id IS NOT NULL)),
  name               text NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  scope              text NOT NULL DEFAULT 'read' CHECK (scope IN ('read')),
  access_hash        bytea NOT NULL UNIQUE CHECK (length(access_hash) = 32),
  -- OAuth access tokens last an hour and are renewed with the refresh token;
  -- personal tokens don't expire until revoked.
  access_expires_at  timestamptz,
  refresh_hash       bytea UNIQUE CHECK (length(refresh_hash) = 32),
  CHECK ((kind = 'oauth') = (refresh_hash IS NOT NULL AND access_expires_at IS NOT NULL)),
  hint               text NOT NULL CHECK (hint ~ '^[A-Za-z0-9_-]{4}$'),
  created_at         timestamptz NOT NULL DEFAULT now(),
  last_used_at       timestamptz,
  revoked_at         timestamptz,
  revoked_by         uuid REFERENCES auth.users(id),
  CHECK ((revoked_at IS NULL) = (revoked_by IS NULL)),
  FOREIGN KEY (business_id, user_id) REFERENCES memberships (business_id, user_id)
);
CREATE INDEX assistant_grants_business ON assistant_grants (business_id, created_at DESC);

ALTER TABLE assistant_grants ENABLE ROW LEVEL SECURITY;
-- Members see their own grants; the owner sees every grant in the business.
CREATE POLICY assistant_grants_select ON assistant_grants FOR SELECT
  USING (app.is_owner(business_id) OR (user_id = app.current_user_id() AND app.is_member(business_id)));
-- Only for yourself, and only roles that can read the books.
CREATE POLICY assistant_grants_insert ON assistant_grants FOR INSERT
  WITH CHECK (user_id = app.current_user_id() AND app.can_read(business_id) AND revoked_at IS NULL);
-- Revoking: your own, or any of the business's as owner.
CREATE POLICY assistant_grants_update ON assistant_grants FOR UPDATE
  USING (app.is_owner(business_id) OR (user_id = app.current_user_id() AND app.is_member(business_id)))
  WITH CHECK (revoked_by = app.current_user_id());
GRANT SELECT, INSERT ON assistant_grants TO ledger_app;
GRANT UPDATE (revoked_at, revoked_by) ON assistant_grants TO ledger_app;

-- ---------------------------------------------------------------------------
-- 3. Authorization codes: one use, ten minutes. Written by the consent screen
--    as the signed-in member; exchanged by the token endpoint, which has no
--    user, through app.redeem_oauth_code().
-- ---------------------------------------------------------------------------
CREATE TABLE oauth_codes (
  code_hash       bytea PRIMARY KEY CHECK (length(code_hash) = 32),
  client_id       text NOT NULL REFERENCES oauth_clients(id),
  business_id     uuid NOT NULL REFERENCES businesses(id),
  user_id         uuid NOT NULL REFERENCES auth.users(id) DEFAULT app.current_user_id(),
  redirect_uri    text NOT NULL,
  code_challenge  text NOT NULL CHECK (code_challenge ~ '^[A-Za-z0-9_-]{43}$'),
  scope           text NOT NULL CHECK (scope IN ('read')),
  expires_at      timestamptz NOT NULL DEFAULT now() + interval '10 minutes',
  used_at         timestamptz,
  FOREIGN KEY (business_id, user_id) REFERENCES memberships (business_id, user_id)
);
ALTER TABLE oauth_codes ENABLE ROW LEVEL SECURITY;
CREATE POLICY oauth_codes_insert ON oauth_codes FOR INSERT
  WITH CHECK (user_id = app.current_user_id() AND app.can_read(business_id) AND used_at IS NULL);
GRANT INSERT ON oauth_codes TO ledger_app;

-- Exchanges a code for a grant. The caller passes the S256 challenge it
-- computed from the PKCE verifier, so a wrong verifier never redeems. A code
-- is spent on the first try, right or wrong.
CREATE FUNCTION app.redeem_oauth_code(
  p_code_hash bytea, p_client_id text, p_redirect_uri text, p_challenge text,
  p_access_hash bytea, p_refresh_hash bytea, p_hint text
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  c oauth_codes;
  g uuid;
BEGIN
  UPDATE oauth_codes SET used_at = now()
   WHERE code_hash = p_code_hash AND used_at IS NULL AND expires_at > now()
   RETURNING * INTO c;
  IF c IS NULL OR c.client_id <> p_client_id OR c.redirect_uri <> p_redirect_uri OR c.code_challenge <> p_challenge THEN
    RETURN NULL;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM memberships m WHERE m.business_id = c.business_id AND m.user_id = c.user_id
                   AND m.revoked_at IS NULL AND m.role IN ('owner', 'bookkeeper', 'accountant')) THEN
    RETURN NULL;
  END IF;
  INSERT INTO assistant_grants (business_id, user_id, kind, client_id, name, scope, access_hash, access_expires_at, refresh_hash, hint)
  SELECT c.business_id, c.user_id, 'oauth', c.client_id, oc.name, c.scope, p_access_hash, now() + interval '1 hour', p_refresh_hash, p_hint
    FROM oauth_clients oc WHERE oc.id = c.client_id
  RETURNING id INTO g;
  RETURN g;
END $$;

-- Rotates an OAuth grant's tokens. The old refresh token stops working.
CREATE FUNCTION app.refresh_assistant_grant(
  p_refresh_hash bytea, p_client_id text, p_access_hash bytea, p_new_refresh_hash bytea, p_hint text
) RETURNS uuid
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  UPDATE assistant_grants g
     SET access_hash = p_access_hash, refresh_hash = p_new_refresh_hash, hint = p_hint,
         access_expires_at = now() + interval '1 hour'
   WHERE g.refresh_hash = p_refresh_hash AND g.client_id = p_client_id AND g.revoked_at IS NULL
     AND EXISTS (SELECT 1 FROM memberships m WHERE m.business_id = g.business_id AND m.user_id = g.user_id
                   AND m.revoked_at IS NULL AND m.role IN ('owner', 'bookkeeper', 'accountant'))
  RETURNING g.id
$$;

-- The grant behind an access token, while it is live and its member still
-- belongs to the business. Notes when it was last used (at most once a minute).
CREATE FUNCTION app.assistant_grant_for(p_access_hash bytea)
RETURNS TABLE (grant_id uuid, business_id uuid, user_id uuid, scope text, name text, role membership_role)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  RETURN QUERY
  UPDATE assistant_grants g SET last_used_at = now()
    FROM memberships m
   WHERE g.access_hash = p_access_hash AND g.revoked_at IS NULL
     AND (g.access_expires_at IS NULL OR g.access_expires_at > now())
     AND m.business_id = g.business_id AND m.user_id = g.user_id AND m.revoked_at IS NULL
     AND m.role IN ('owner', 'bookkeeper', 'accountant')
     AND (g.last_used_at IS NULL OR g.last_used_at < now() - interval '1 minute')
  RETURNING g.id, g.business_id, g.user_id, g.scope, g.name, m.role;
  IF NOT FOUND THEN
    RETURN QUERY
    SELECT g.id, g.business_id, g.user_id, g.scope, g.name, m.role
      FROM assistant_grants g JOIN memberships m ON m.business_id = g.business_id AND m.user_id = g.user_id
     WHERE g.access_hash = p_access_hash AND g.revoked_at IS NULL
       AND (g.access_expires_at IS NULL OR g.access_expires_at > now())
       AND m.revoked_at IS NULL AND m.role IN ('owner', 'bookkeeper', 'accountant');
  END IF;
END $$;

REVOKE ALL ON FUNCTION app.redeem_oauth_code(bytea, text, text, text, bytea, bytea, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.refresh_assistant_grant(bytea, text, bytea, bytea, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.assistant_grant_for(bytea) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.redeem_oauth_code(bytea, text, text, text, bytea, bytea, text) TO ledger_app;
GRANT EXECUTE ON FUNCTION app.refresh_assistant_grant(bytea, text, bytea, bytea, text) TO ledger_app;
GRANT EXECUTE ON FUNCTION app.assistant_grant_for(bytea) TO ledger_app;
