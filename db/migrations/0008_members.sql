-- 0008_members
-- Owners can let other people into a business from the app. Two guards the
-- members screen relies on; adding a member itself needs nothing new (owners
-- could already insert and update memberships under the existing policies).

-- ---------------------------------------------------------------------------
-- 1. Only a membership's role and its revoked date may ever change. Before
--    this, the grant allowed an owner's session to rewrite any column,
--    including which business or user a membership belongs to.
-- ---------------------------------------------------------------------------
REVOKE UPDATE ON memberships FROM ledger_app;
GRANT UPDATE (role, revoked_at) ON memberships TO ledger_app;

-- ---------------------------------------------------------------------------
-- 2. A business always keeps at least one active owner. Removing or demoting
--    the last one is refused, so nobody can lock a business with no one able
--    to manage it. The business row is locked first, so two owners removing
--    each other at the same moment cannot both succeed.
-- ---------------------------------------------------------------------------
CREATE FUNCTION app.keep_one_owner() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF OLD.role = 'owner' AND OLD.revoked_at IS NULL
     AND (NEW.role <> 'owner' OR NEW.revoked_at IS NOT NULL) THEN
    PERFORM 1 FROM businesses WHERE id = OLD.business_id FOR UPDATE;
    IF NOT EXISTS (
      SELECT 1 FROM memberships m
       WHERE m.business_id = OLD.business_id AND m.user_id <> OLD.user_id
         AND m.role = 'owner' AND m.revoked_at IS NULL
    ) THEN
      RAISE EXCEPTION 'A business needs at least one owner' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER keep_one_owner BEFORE UPDATE ON memberships
  FOR EACH ROW EXECUTE FUNCTION app.keep_one_owner();
