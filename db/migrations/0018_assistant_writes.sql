-- Phase 4, PR 3: assistants that can record, with a history that can be undone,
-- and rate limits on the assistant endpoints.
--
-- A grant's scope is now 'read' or 'read write'. Writing needs a role that can
-- write (owner or bookkeeper) when the grant is made, and still when it is used:
-- row-level security checks the member's role on every call.

-- ---------------------------------------------------------------------------
-- 1. Scope
-- ---------------------------------------------------------------------------
ALTER TABLE assistant_grants DROP CONSTRAINT assistant_grants_scope_check;
ALTER TABLE assistant_grants ADD CONSTRAINT assistant_grants_scope_check CHECK (scope IN ('read', 'read write'));
ALTER TABLE oauth_codes DROP CONSTRAINT oauth_codes_scope_check;
ALTER TABLE oauth_codes ADD CONSTRAINT oauth_codes_scope_check CHECK (scope IN ('read', 'read write'));

DROP POLICY assistant_grants_insert ON assistant_grants;
CREATE POLICY assistant_grants_insert ON assistant_grants FOR INSERT
  WITH CHECK (user_id = app.current_user_id() AND app.can_read(business_id) AND revoked_at IS NULL
              AND (scope = 'read' OR app.can_write(business_id)));
DROP POLICY oauth_codes_insert ON oauth_codes;
CREATE POLICY oauth_codes_insert ON oauth_codes FOR INSERT
  WITH CHECK (user_id = app.current_user_id() AND app.can_read(business_id) AND used_at IS NULL
              AND (scope = 'read' OR app.can_write(business_id)));

-- ---------------------------------------------------------------------------
-- 2. What assistants changed, so a person can see it and undo it
-- ---------------------------------------------------------------------------
CREATE TABLE assistant_changes (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id   uuid NOT NULL REFERENCES businesses(id),
  grant_id      uuid NOT NULL REFERENCES assistant_grants(id),
  user_id       uuid NOT NULL REFERENCES auth.users(id) DEFAULT app.current_user_id(),
  tool          text NOT NULL CHECK (tool ~ '^[a-z_]{1,40}$'),
  summary       text NOT NULL CHECK (length(summary) BETWEEN 1 AND 300),
  target_table  text NOT NULL CHECK (target_table IN ('payments', 'expenses', 'payment_lines', 'expense_lines', 'fees')),
  target_id     uuid NOT NULL,
  -- What undoing needs, such as the category a line had before.
  undo          jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(undo) = 'object' AND octet_length(undo::text) <= 2000),
  created_at    timestamptz NOT NULL DEFAULT now(),
  undone_at     timestamptz,
  undone_by     uuid REFERENCES auth.users(id),
  CHECK ((undone_at IS NULL) = (undone_by IS NULL))
);
CREATE INDEX assistant_changes_business ON assistant_changes (business_id, created_at DESC);

ALTER TABLE assistant_changes ENABLE ROW LEVEL SECURITY;
CREATE POLICY assistant_changes_select ON assistant_changes FOR SELECT USING (app.can_read(business_id));
CREATE POLICY assistant_changes_insert ON assistant_changes FOR INSERT
  WITH CHECK (app.can_write(business_id) AND user_id = app.current_user_id() AND undone_at IS NULL);
CREATE POLICY assistant_changes_update ON assistant_changes FOR UPDATE USING (app.can_write(business_id))
  WITH CHECK (app.can_write(business_id) AND undone_by = app.current_user_id());
GRANT SELECT, INSERT ON assistant_changes TO ledger_app;
GRANT UPDATE (undone_at, undone_by) ON assistant_changes TO ledger_app;
SELECT app.audit_table('assistant_changes');

-- ---------------------------------------------------------------------------
-- 3. Rate limits: a counter per key per fixed window. Keys are grant ids or
--    hashed client addresses, never raw addresses.
-- ---------------------------------------------------------------------------
CREATE TABLE rate_limits (
  key           text NOT NULL CHECK (length(key) BETWEEN 1 AND 120),
  window_start  timestamptz NOT NULL,
  hits          integer NOT NULL DEFAULT 1,
  PRIMARY KEY (key, window_start)
);

-- Counts one hit and says whether it is within the limit.
CREATE FUNCTION app.rate_limit_hit(p_key text, p_window_seconds integer, p_max integer)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  w timestamptz := to_timestamp(floor(extract(epoch FROM now()) / p_window_seconds) * p_window_seconds);
  n integer;
BEGIN
  INSERT INTO rate_limits (key, window_start) VALUES (p_key, w)
  ON CONFLICT (key, window_start) DO UPDATE SET hits = rate_limits.hits + 1
  RETURNING hits INTO n;
  -- Now and then, clear windows older than a day.
  IF random() < 0.01 THEN
    DELETE FROM rate_limits WHERE window_start < now() - interval '1 day';
  END IF;
  RETURN n <= p_max;
END $$;
REVOKE ALL ON FUNCTION app.rate_limit_hit(text, integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.rate_limit_hit(text, integer, integer) TO ledger_app;

-- ---------------------------------------------------------------------------
-- 4. The token endpoint now says which scope it granted.
-- ---------------------------------------------------------------------------
DROP FUNCTION app.redeem_oauth_code(bytea, text, text, text, bytea, bytea, text);
CREATE FUNCTION app.redeem_oauth_code(
  p_code_hash bytea, p_client_id text, p_redirect_uri text, p_challenge text,
  p_access_hash bytea, p_refresh_hash bytea, p_hint text
) RETURNS TABLE (grant_id uuid, scope text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  c oauth_codes;
BEGIN
  UPDATE oauth_codes SET used_at = now()
   WHERE code_hash = p_code_hash AND used_at IS NULL AND expires_at > now()
   RETURNING * INTO c;
  IF c IS NULL OR c.client_id <> p_client_id OR c.redirect_uri <> p_redirect_uri OR c.code_challenge <> p_challenge THEN
    RETURN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM memberships m WHERE m.business_id = c.business_id AND m.user_id = c.user_id
                   AND m.revoked_at IS NULL AND m.role IN ('owner', 'bookkeeper', 'accountant')) THEN
    RETURN;
  END IF;
  RETURN QUERY
  INSERT INTO assistant_grants AS g (business_id, user_id, kind, client_id, name, scope, access_hash, access_expires_at, refresh_hash, hint)
  SELECT c.business_id, c.user_id, 'oauth', c.client_id, oc.name, c.scope, p_access_hash, now() + interval '1 hour', p_refresh_hash, p_hint
    FROM oauth_clients oc WHERE oc.id = c.client_id
  RETURNING g.id, g.scope;
END $$;

DROP FUNCTION app.refresh_assistant_grant(bytea, text, bytea, bytea, text);
CREATE FUNCTION app.refresh_assistant_grant(
  p_refresh_hash bytea, p_client_id text, p_access_hash bytea, p_new_refresh_hash bytea, p_hint text
) RETURNS TABLE (grant_id uuid, scope text)
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  UPDATE assistant_grants g
     SET access_hash = p_access_hash, refresh_hash = p_new_refresh_hash, hint = p_hint,
         access_expires_at = now() + interval '1 hour'
   WHERE g.refresh_hash = p_refresh_hash AND g.client_id = p_client_id AND g.revoked_at IS NULL
     AND EXISTS (SELECT 1 FROM memberships m WHERE m.business_id = g.business_id AND m.user_id = g.user_id
                   AND m.revoked_at IS NULL AND m.role IN ('owner', 'bookkeeper', 'accountant'))
  RETURNING g.id, g.scope
$$;

REVOKE ALL ON FUNCTION app.redeem_oauth_code(bytea, text, text, text, bytea, bytea, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.refresh_assistant_grant(bytea, text, bytea, bytea, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.redeem_oauth_code(bytea, text, text, text, bytea, bytea, text) TO ledger_app;
GRANT EXECUTE ON FUNCTION app.refresh_assistant_grant(bytea, text, bytea, bytea, text) TO ledger_app;
