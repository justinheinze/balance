-- 0015_year_end_and_accountant
-- 1. The year-end package: one zip for the tax preparer with every report (PDF
-- and CSV), the raw CSV exports, the year's receipts in folders by month and
-- the preparer questions. It is built in the background, stored in the
-- private blob store, and downloaded by members who can export, or by
-- anyone holding a share link until it expires.
-- 2. The preparer's side: an accountant can mark a preparer question
-- confirmed and leave notes on it, but never edits the ledger or settings.

CREATE TYPE package_status AS ENUM ('queued', 'building', 'ready', 'failed', 'replaced');

CREATE TABLE year_end_packages (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id       uuid NOT NULL REFERENCES businesses(id),
  -- The fiscal year's start year; [period_from, period_to) is that year.
  year              integer NOT NULL CHECK (year BETWEEN 2000 AND 2100),
  period_from       date NOT NULL,
  period_to         date NOT NULL CHECK (period_to > period_from),
  status            package_status NOT NULL DEFAULT 'queued',
  requested_by      uuid NOT NULL REFERENCES auth.users(id),
  requested_at      timestamptz NOT NULL DEFAULT now(),
  started_at        timestamptz,
  finished_at       timestamptz,
  attempts          integer NOT NULL DEFAULT 0,
  blob_pathname     text CHECK (blob_pathname LIKE 'packages/' || business_id::text || '/%'),
  byte_size         bigint,
  file_count        integer,
  receipt_count     integer,
  error             text CHECK (length(error) <= 500),
  -- A share link: only the SHA-256 of the token is stored.
  share_token_hash  bytea UNIQUE CHECK (length(share_token_hash) = 32),
  share_expires_at  timestamptz,
  shared_by         uuid REFERENCES auth.users(id),
  CHECK (status <> 'ready' OR blob_pathname IS NOT NULL),
  CHECK ((share_token_hash IS NULL) = (share_expires_at IS NULL))
);
CREATE INDEX year_end_packages_business ON year_end_packages (business_id, year, requested_at DESC);

-- Owners and accountants (the roles that can export) request, build and
-- share packages. They hold the whole ledger, so nobody else may read them.
ALTER TABLE year_end_packages ENABLE ROW LEVEL SECURITY;
CREATE POLICY packages_select ON year_end_packages FOR SELECT USING (app.has_role(business_id, '{owner,accountant}'));
CREATE POLICY packages_insert ON year_end_packages FOR INSERT
  WITH CHECK (app.has_role(business_id, '{owner,accountant}') AND requested_by = app.current_user_id() AND status = 'queued');
CREATE POLICY packages_update ON year_end_packages FOR UPDATE USING (app.has_role(business_id, '{owner,accountant}'));
GRANT SELECT, INSERT, UPDATE ON year_end_packages TO ledger_app;
SELECT app.audit_table('year_end_packages');

-- Background work: packages whose build never started or stalled, so the
-- daily job can build them as the member who asked. Ids only.
CREATE FUNCTION app.packages_due()
RETURNS TABLE (package_id uuid, business_id uuid, requested_by uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT p.id, p.business_id, p.requested_by
    FROM year_end_packages p
   WHERE p.attempts < 3
     AND ((p.status = 'queued' AND p.requested_at < now() - interval '5 minutes')
       OR (p.status = 'building' AND p.started_at < now() - interval '20 minutes'))
   ORDER BY p.requested_at
   LIMIT 10
$$;

-- A shared package, by the SHA-256 of its token, while the link is live.
CREATE FUNCTION app.shared_package(p_token_hash bytea)
RETURNS TABLE (blob_pathname text, year integer, business_name text, period_from date)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT p.blob_pathname, p.year, b.name, p.period_from
    FROM year_end_packages p JOIN businesses b ON b.id = p.business_id
   WHERE p.share_token_hash = p_token_hash AND p.share_expires_at > now() AND p.status = 'ready'
$$;

REVOKE ALL ON FUNCTION app.packages_due() FROM PUBLIC;
REVOKE ALL ON FUNCTION app.shared_package(bytea) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.packages_due() TO ledger_app;
GRANT EXECUTE ON FUNCTION app.shared_package(bytea) TO ledger_app;

-- ---------------------------------------------------------------------------
-- 2. Preparer confirmations and notes
-- ---------------------------------------------------------------------------

-- Marks one preparer question confirmed (today) or not. Owners and
-- accountants only, and it touches nothing but that one key, which is why it
-- runs as definer: accountants can't update tax settings otherwise.
CREATE FUNCTION app.set_preparer_confirmed(p_business uuid, p_topic text, p_confirmed boolean)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT app.has_role(p_business, '{owner,accountant}') THEN
    RAISE EXCEPTION 'Only an owner or accountant can confirm preparer questions';
  END IF;
  IF p_topic !~ '^[a-z_]{2,40}$' THEN
    RAISE EXCEPTION 'Unknown question';
  END IF;
  UPDATE business_tax_settings
     SET confirmed_by_preparer = CASE WHEN p_confirmed
           THEN confirmed_by_preparer || jsonb_build_object(p_topic, to_char(app.local_date(p_business, now()), 'YYYY-MM-DD'))
           ELSE confirmed_by_preparer - p_topic END,
         updated_by = app.current_user_id(), updated_at = now()
   WHERE business_id = p_business;
END $$;
REVOKE ALL ON FUNCTION app.set_preparer_confirmed(uuid, text, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.set_preparer_confirmed(uuid, text, boolean) TO ledger_app;

-- Notes on a preparer question, from the owner or the accountant. Notes are
-- withdrawn by their author, never deleted.
CREATE TABLE preparer_notes (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id  uuid NOT NULL REFERENCES businesses(id),
  topic        text NOT NULL CHECK (topic ~ '^[a-z_]{2,40}$'),
  body         text NOT NULL CHECK (length(btrim(body)) BETWEEN 1 AND 2000),
  author_id    uuid NOT NULL REFERENCES auth.users(id) DEFAULT app.current_user_id(),
  author_role  membership_role NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  withdrawn_at timestamptz
);
CREATE INDEX preparer_notes_business ON preparer_notes (business_id, topic, created_at);

ALTER TABLE preparer_notes ENABLE ROW LEVEL SECURITY;
CREATE POLICY preparer_notes_select ON preparer_notes FOR SELECT USING (app.can_read(business_id));
CREATE POLICY preparer_notes_insert ON preparer_notes FOR INSERT
  WITH CHECK (app.has_role(business_id, '{owner,accountant}') AND author_id = app.current_user_id()
              AND app.has_role(business_id, ARRAY[author_role]) AND withdrawn_at IS NULL);
CREATE POLICY preparer_notes_update ON preparer_notes FOR UPDATE
  USING (author_id = app.current_user_id() AND app.has_role(business_id, '{owner,accountant}'));
GRANT SELECT, INSERT, UPDATE (withdrawn_at) ON preparer_notes TO ledger_app;
SELECT app.audit_table('preparer_notes');
