-- 0048_operator
-- For whoever runs a hosted copy: what went wrong, and who is using it.
--
--   1. app_errors: failures the app couldn't handle, kept for thirty days so
--      the host can see them without a separate service.
--   2. business_activity: when each business last saved something, kept as
--      one small row so nobody has to search the change history to find out.
--      Functions for the operator's page: totals, a list of businesses with
--      their owners, plan and last activity, and the recent errors. They
--      return who uses the copy and how much, never what is in anyone's books.
--      The app only calls them for people named in OPERATOR_EMAILS.
--   3. app.billing_set_complimentary: makes a business free for good, or
--      takes that back.
-- No platform names appear here.

-- ---------------------------------------------------------------------------
-- 1. Errors
-- ---------------------------------------------------------------------------
CREATE TABLE app_errors (
  id       bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  at       timestamptz NOT NULL DEFAULT now(),
  -- The short code the person saw on the error screen, when there was one.
  digest   text CHECK (length(digest) <= 80),
  message  text NOT NULL CHECK (length(message) <= 500),
  -- Where it happened: the page or route, never the query string.
  path     text CHECK (length(path) <= 300),
  method   text CHECK (length(method) <= 10),
  kind     text CHECK (length(kind) <= 40),
  -- How many times the same failure happened since `at`.
  seen     integer NOT NULL DEFAULT 1,
  last_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX app_errors_at ON app_errors (last_at DESC);
-- No policy and no grant: written and read only through the functions below.
ALTER TABLE app_errors ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint

-- Notes one failure. The same failure in the same place within the hour is
-- counted on the row already there, so a loop can't fill the table. Rows
-- older than thirty days are dropped as new ones arrive.
CREATE FUNCTION app.report_error(p_digest text, p_message text, p_path text, p_method text, p_kind text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  msg text := left(coalesce(nullif(btrim(p_message), ''), 'Unknown error'), 500);
  pth text := left(p_path, 300);
  found_id bigint;
BEGIN
  SELECT id INTO found_id FROM app_errors
   WHERE last_at > now() - interval '1 hour' AND message = msg AND path IS NOT DISTINCT FROM pth
   ORDER BY last_at DESC LIMIT 1;
  IF found_id IS NOT NULL THEN
    UPDATE app_errors SET seen = seen + 1, last_at = now() WHERE id = found_id;
  ELSE
    INSERT INTO app_errors (digest, message, path, method, kind)
    VALUES (left(p_digest, 80), msg, pth, left(p_method, 10), left(p_kind, 40));
    DELETE FROM app_errors WHERE last_at < now() - interval '30 days';
  END IF;
END $$;
REVOKE ALL ON FUNCTION app.report_error(text, text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.report_error(text, text, text, text, text) TO ledger_app;
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- 2. The operator's page
-- ---------------------------------------------------------------------------
-- When a business last saved anything. The app notes it after a save, at
-- most once every few minutes for each business, so it costs next to nothing.
CREATE TABLE business_activity (
  business_id uuid PRIMARY KEY REFERENCES businesses(id) ON DELETE CASCADE,
  last_at     timestamptz NOT NULL DEFAULT now()
);
-- No policy and no grant: written and read only through the functions below.
ALTER TABLE business_activity ENABLE ROW LEVEL SECURITY;
-- Businesses that already exist start from the newest change on record.
INSERT INTO business_activity (business_id, last_at)
SELECT a.business_id, max(a.at) FROM audit_log a GROUP BY a.business_id;
--> statement-breakpoint

CREATE FUNCTION app.note_activity(b uuid) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  INSERT INTO business_activity (business_id)
  SELECT id FROM businesses WHERE id = b
  ON CONFLICT (business_id) DO UPDATE SET last_at = now()
   WHERE business_activity.last_at < now() - interval '5 minutes'
$$;
REVOKE ALL ON FUNCTION app.note_activity(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.note_activity(uuid) TO ledger_app;
--> statement-breakpoint

CREATE FUNCTION app.operator_totals()
RETURNS TABLE (people bigint, businesses bigint, new_businesses_30d bigint, samples bigint, in_trial bigint, paying bigint,
               past_due bigint, read_only bigint, complimentary bigint, errors_24h bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT
    (SELECT count(*) FROM auth.users WHERE deleted_at IS NULL),
    (SELECT count(*) FROM businesses),
    (SELECT count(*) FROM businesses WHERE created_at > now() - interval '30 days'),
    (SELECT count(*) FROM demo_businesses),
    (SELECT count(*) FROM business_billing WHERE NOT complimentary AND coalesce(status, '') NOT IN ('trialing', 'active', 'past_due') AND trial_ends_at > now()),
    (SELECT count(*) FROM business_billing WHERE NOT complimentary AND status IN ('trialing', 'active')),
    (SELECT count(*) FROM business_billing WHERE NOT complimentary AND status = 'past_due'),
    (SELECT count(*) FROM business_billing WHERE app.billing_rule(complimentary, status, trial_ends_at)),
    (SELECT count(*) FROM business_billing WHERE complimentary),
    (SELECT coalesce(sum(seen), 0) FROM app_errors WHERE last_at > now() - interval '24 hours')
$$;
REVOKE ALL ON FUNCTION app.operator_totals() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.operator_totals() TO ledger_app;
--> statement-breakpoint

-- Businesses, newest first, optionally only those whose name or an owner's
-- email contains the search text. Who and how much, nothing from the books.
CREATE FUNCTION app.operator_businesses(search text, lim integer, skip integer)
RETURNS TABLE (business_id uuid, name text, created_at timestamptz, sample boolean, owners text[], members bigint,
               last_activity timestamptz, entries bigint, storage_bytes bigint,
               trial_ends_at timestamptz, status text, current_period_end timestamptz, cancel_at_period_end boolean,
               complimentary boolean, read_only boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT b.id, b.name, b.created_at,
         EXISTS (SELECT 1 FROM demo_businesses d WHERE d.business_id = b.id),
         ARRAY(SELECT u.email::text FROM memberships m JOIN auth.users u ON u.id = m.user_id
                WHERE m.business_id = b.id AND m.role = 'owner' AND m.revoked_at IS NULL ORDER BY m.created_at),
         (SELECT count(*) FROM memberships m WHERE m.business_id = b.id AND m.revoked_at IS NULL),
         (SELECT a.last_at FROM business_activity a WHERE a.business_id = b.id),
         (SELECT count(*) FROM payments p WHERE p.business_id = b.id) + (SELECT count(*) FROM expenses e WHERE e.business_id = b.id),
         (SELECT s.storage_bytes FROM app.usage_sizes(b.id) s),
         x.trial_ends_at, x.status, x.current_period_end, coalesce(x.cancel_at_period_end, false),
         coalesce(x.complimentary, false),
         coalesce(app.billing_rule(x.complimentary, x.status, x.trial_ends_at), false)
    FROM businesses b LEFT JOIN business_billing x ON x.business_id = b.id
   WHERE coalesce(btrim(search), '') = ''
      OR b.name ILIKE '%' || replace(replace(replace(btrim(search), '\', '\\'), '%', '\%'), '_', '\_') || '%'
      OR EXISTS (SELECT 1 FROM memberships m JOIN auth.users u ON u.id = m.user_id
                  WHERE m.business_id = b.id AND m.role = 'owner' AND m.revoked_at IS NULL
                    AND u.email::text ILIKE '%' || replace(replace(replace(btrim(search), '\', '\\'), '%', '\%'), '_', '\_') || '%')
   ORDER BY b.created_at DESC, b.id
   LIMIT least(greatest(lim, 1), 200) OFFSET greatest(skip, 0)
$$;
REVOKE ALL ON FUNCTION app.operator_businesses(text, integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.operator_businesses(text, integer, integer) TO ledger_app;
--> statement-breakpoint

CREATE FUNCTION app.operator_errors(lim integer)
RETURNS TABLE (id bigint, at timestamptz, last_at timestamptz, seen integer, digest text, message text, path text, method text, kind text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT e.id, e.at, e.last_at, e.seen, e.digest, e.message, e.path, e.method, e.kind
    FROM app_errors e ORDER BY e.last_at DESC LIMIT least(greatest(lim, 1), 200)
$$;
REVOKE ALL ON FUNCTION app.operator_errors(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.operator_errors(integer) TO ledger_app;
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- 3. Free for good
-- ---------------------------------------------------------------------------
-- For the host's own books, or a friend's. A free business is never
-- read-only, whatever its trial or subscription says.
CREATE FUNCTION app.billing_set_complimentary(b uuid, free boolean, trial_days integer) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  INSERT INTO business_billing (business_id, trial_ends_at, complimentary)
  SELECT id, now() + make_interval(days => greatest(trial_days, 0)), free FROM businesses WHERE id = b
  ON CONFLICT (business_id) DO UPDATE SET complimentary = excluded.complimentary, updated_at = now();
END $$;
REVOKE ALL ON FUNCTION app.billing_set_complimentary(uuid, boolean, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.billing_set_complimentary(uuid, boolean, integer) TO ledger_app;
