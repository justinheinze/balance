-- 0007_ingest_and_profile
-- Two small permission fixes the import pipeline needs, plus the business
-- profile that first-run onboarding fills in.

-- ---------------------------------------------------------------------------
-- 1. external_refs: a re-import points the link at the newest raw event and
--    refreshes its source-only details. Only those two columns may change.
-- ---------------------------------------------------------------------------
CREATE POLICY external_refs_update ON external_refs FOR UPDATE USING (app.can_enter(business_id));
GRANT UPDATE (raw_event_id, details) ON external_refs TO ledger_app;

-- ---------------------------------------------------------------------------
-- 2. Bookkeepers can save CSV column mappings, not only owners. Connections
--    that hold credentials (Phase 2) will still be created by owners through
--    the connect flow; the check below keeps bookkeepers to credential-free ones.
-- ---------------------------------------------------------------------------
DROP POLICY connections_insert ON connections;
CREATE POLICY connections_insert ON connections FOR INSERT
  WITH CHECK (app.is_owner(business_id) OR (app.can_write(business_id) AND credentials_ref IS NULL));

-- ---------------------------------------------------------------------------
-- 3. Business profile: what the business does, answered during onboarding.
--    The app turns features on or off from these (e.g. no gift card fields
--    for a center that doesn't sell them). NULL = not answered yet.
-- ---------------------------------------------------------------------------
CREATE TYPE practitioner_arrangement AS ENUM
  ('owner_only', 'employees', 'contractors', 'room_renters', 'mixed');

CREATE TABLE business_profiles (
  business_id               uuid PRIMARY KEY REFERENCES businesses(id),
  sells_retail              boolean,
  collects_sales_tax        boolean,
  sells_gift_cards          boolean,
  sells_packages            boolean,   -- packages or memberships
  practitioner_arrangement  practitioner_arrangement,
  accepts_hsa_fsa           boolean,
  onboarding_completed_at   timestamptz,
  updated_at                timestamptz NOT NULL DEFAULT now(),
  updated_by                uuid REFERENCES auth.users(id)
);
CREATE TRIGGER touch BEFORE UPDATE ON business_profiles FOR EACH ROW EXECUTE FUNCTION app.touch();

ALTER TABLE business_profiles ENABLE ROW LEVEL SECURITY;
CREATE POLICY business_profiles_select ON business_profiles FOR SELECT USING (app.is_member(business_id));
CREATE POLICY business_profiles_update ON business_profiles FOR UPDATE USING (app.is_owner(business_id));
GRANT SELECT, UPDATE ON business_profiles TO ledger_app;
SELECT app.audit_table('business_profiles');

-- Tax settings the owner answered "Ask my preparer" for during onboarding.
-- They keep their safe default and appear on the printable preparer list.
ALTER TABLE business_tax_settings ADD COLUMN ask_preparer text[] NOT NULL DEFAULT '{}'
  CHECK (ask_preparer <@ ARRAY['entity_type', 'accounting_basis', 'tips_in_gross_receipts',
    'revenue_presentation', 'sales_tax_in_gross_receipts', 'apply_business_use_pct',
    'sales_tax_taxable_items', 'category_tax_lines']);

-- Onboarding creates the profile row along with everything else.
CREATE OR REPLACE FUNCTION app.create_business(p_name text, p_entity_type entity_type, p_time_zone text)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  b uuid;
BEGIN
  IF app.current_user_id() IS NULL THEN
    RAISE EXCEPTION 'Sign in before creating a business';
  END IF;
  INSERT INTO businesses (name, entity_type, time_zone)
  VALUES (p_name, p_entity_type, p_time_zone) RETURNING id INTO b;
  INSERT INTO business_tax_settings (business_id, updated_by) VALUES (b, app.current_user_id());
  INSERT INTO business_profiles (business_id, updated_by) VALUES (b, app.current_user_id());
  INSERT INTO memberships (business_id, user_id, role) VALUES (b, app.current_user_id(), 'owner');
  PERFORM set_config('app.business_id', b::text, true);
  PERFORM app.seed_default_categories(b);
  RETURN b;
END $$;
