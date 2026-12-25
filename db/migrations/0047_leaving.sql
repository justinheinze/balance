-- 0047_leaving
-- Leaving: deleting a business, deleting an account, and signing out everywhere.
--
--   1. auth.users gains session_version. A sign-in carries the number it was
--      made under; raising the number ends every sign-in made before
--      ("Sign out everywhere"). deleted_at marks an account its owner deleted.
--   2. app.delete_business removes a business and everything in it, for good.
--      Until now only a sample business could be deleted. Owners only, and
--      only when the business's name is typed back.
--   3. app.delete_account takes a person's name, email and ways of signing
--      in off the record and ends their access. What they entered in other
--      people's businesses stays in those books, without their name.
-- No platform names appear here.

-- ---------------------------------------------------------------------------
-- 1. Signing out everywhere
-- ---------------------------------------------------------------------------
ALTER TABLE auth.users
  ADD COLUMN session_version integer NOT NULL DEFAULT 0,
  ADD COLUMN deleted_at timestamptz;
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- 2. Deleting a business
-- ---------------------------------------------------------------------------
-- Deletes the business and every row that belongs to it, in whatever order
-- the foreign keys allow, so tables added later are covered too. The
-- no-delete guards let a row go only while app.purging_business names its
-- own business, which only this function and app.purge_demo_business set.
--
-- The files a business keeps (receipts, year-end packages) are outside the
-- database; the app removes them once this has succeeded.
CREATE FUNCTION app.delete_business(b uuid, typed_name text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  real_name text;
  pending regclass[];
  blocked regclass[];
  t regclass;
  passes int := 0;
BEGIN
  IF NOT app.is_owner(b) THEN
    RAISE EXCEPTION 'Only an owner can delete a business' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT name INTO real_name FROM businesses WHERE id = b FOR UPDATE;
  IF real_name IS NULL OR lower(btrim(coalesce(typed_name, ''))) <> lower(btrim(real_name)) THEN
    RAISE EXCEPTION 'Type the name of the business to delete it' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM set_config('app.purging_business', b::text, true);

  SELECT array_agg(c.oid::regclass) INTO pending
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'business_id' AND NOT a.attisdropped
   WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p');

  LOOP
    blocked := '{}';
    FOREACH t IN ARRAY pending LOOP
      BEGIN
        EXECUTE format('DELETE FROM %s WHERE business_id = $1', t) USING b;
      EXCEPTION WHEN foreign_key_violation THEN
        -- Another table still points at these rows; try again next pass.
        blocked := blocked || t;
      END;
    END LOOP;
    EXIT WHEN cardinality(blocked) = 0;
    passes := passes + 1;
    IF passes > 40 OR cardinality(blocked) = cardinality(pending) THEN
      RAISE EXCEPTION 'Could not delete the business: % still referenced', blocked;
    END IF;
    pending := blocked;
  END LOOP;

  DELETE FROM businesses WHERE id = b;
  PERFORM set_config('app.purging_business', '', true);
END $$;
REVOKE ALL ON FUNCTION app.delete_business(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.delete_business(uuid, text) TO ledger_app;
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- 3. Deleting an account
-- ---------------------------------------------------------------------------
-- The businesses only this person owns. Each has to be deleted, or given
-- another owner, before the account can go: a business with nobody able to
-- manage it would be stranded.
CREATE FUNCTION app.only_owner_of() RETURNS TABLE (business_id uuid, name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT b.id, b.name
    FROM memberships m JOIN businesses b ON b.id = m.business_id
   WHERE m.user_id = app.current_user_id() AND m.role = 'owner' AND m.revoked_at IS NULL
     AND NOT EXISTS (
       SELECT 1 FROM memberships o
        WHERE o.business_id = m.business_id AND o.user_id <> m.user_id AND o.role = 'owner' AND o.revoked_at IS NULL)
   ORDER BY b.name
$$;
REVOKE ALL ON FUNCTION app.only_owner_of() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.only_owner_of() TO ledger_app;
--> statement-breakpoint

-- Deletes the signed-in person's account. Their email, name, passkeys,
-- linked sign-ins, devices and connected assistants are removed and every
-- membership ends. The row itself stays, nameless, because entries they
-- made in businesses that still exist point at it; those entries belong to
-- those businesses' books. Returns the businesses they were removed from.
CREATE FUNCTION app.delete_account() RETURNS SETOF uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  u uuid := app.current_user_id();
  old_email text;
BEGIN
  IF u IS NULL THEN
    RAISE EXCEPTION 'Nobody is signed in' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF EXISTS (SELECT 1 FROM app.only_owner_of()) THEN
    RAISE EXCEPTION 'Delete the businesses only you own, or give them another owner, first' USING ERRCODE = 'check_violation';
  END IF;
  SELECT email::text INTO old_email FROM auth.users WHERE id = u AND deleted_at IS NULL FOR UPDATE;
  IF old_email IS NULL THEN RETURN; END IF;

  RETURN QUERY UPDATE memberships SET revoked_at = now() WHERE user_id = u AND revoked_at IS NULL RETURNING memberships.business_id;
  UPDATE assistant_grants SET revoked_at = now(), revoked_by = u WHERE user_id = u AND revoked_at IS NULL;
  DELETE FROM oauth_codes WHERE user_id = u;
  DELETE FROM receipt_upload_tickets WHERE user_id = u;
  DELETE FROM push_subscriptions WHERE user_id = u;
  DELETE FROM notification_prefs WHERE user_id = u;
  DELETE FROM auth.passkeys WHERE user_id = u;
  DELETE FROM auth.accounts WHERE user_id = u;
  DELETE FROM auth.verification_tokens WHERE identifier = old_email;
  UPDATE auth.users
     SET email = 'deleted-' || u::text || '@deleted.invalid', name = 'Deleted account', email_verified = NULL,
         session_version = session_version + 1, deleted_at = now()
   WHERE id = u;
END $$;
REVOKE ALL ON FUNCTION app.delete_account() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.delete_account() TO ledger_app;
