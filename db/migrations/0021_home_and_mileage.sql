-- 0021_home_and_mileage
-- Businesses run from home or on the road: a stylist with a chair in the
-- spare room, a massage therapist who drives to clients. Their biggest
-- deductions are a share of the home and their driving, and both depend on
-- tax rules (which method, whether the space qualifies). Balance collects the
-- facts and leaves every rule to the preparer. It never works out a home
-- office deduction or a mileage deduction.
--
--   1. business_profiles.work_locations: where the work happens, from
--      onboarding. NULL = not answered.
--   2. Whole-home cost categories, kept off the P&L. Seeded only for a
--      business that works from home (app.seed_home_categories).
--   3. home_office_facts: floor area (sq ft) and months used, per tax year.
--   4. mileage_trips: a simple log of business driving.
-- No platform names appear here.

-- ---------------------------------------------------------------------------
-- 1. Where the work happens
-- ---------------------------------------------------------------------------
ALTER TABLE business_profiles ADD COLUMN work_locations text[]
  CHECK (work_locations <@ ARRAY['own_space', 'rented_space', 'home', 'clients']);

-- ---------------------------------------------------------------------------
-- 2. Whole-home costs. Recorded at their full amount and held off the P&L:
--    what share counts, and how, is for the preparer.
-- ---------------------------------------------------------------------------
CREATE FUNCTION app.home_category_template()
RETURNS TABLE (template_key text, name text, sort_order int)
LANGUAGE sql IMMUTABLE AS $$
  SELECT * FROM (VALUES
    ('home_rent',      'Home: rent or mortgage interest (whole home)', 900),
    ('home_utilities', 'Home: utilities (whole home)',                 910),
    ('home_insurance', 'Home: insurance (whole home)',                 920),
    ('home_repairs',   'Home: repairs and upkeep (whole home)',        930),
    ('home_taxes',     'Home: property tax (whole home)',              940)
  ) AS t (template_key, name, sort_order)
$$;

-- Adds the home cost categories the business doesn't have yet. Safe to run again.
CREATE FUNCTION app.seed_home_categories(b uuid) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  added integer;
BEGIN
  IF NOT app.is_owner(b) THEN
    RAISE EXCEPTION 'Only an owner of this business can add categories this way';
  END IF;
  INSERT INTO categories (business_id, template_key, name, type, on_pnl, sort_order, tax_line_is_placeholder)
  SELECT b, t.template_key, t.name, 'expense', false, t.sort_order, true
    FROM app.home_category_template() t
  ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS added = ROW_COUNT;
  RETURN added;
END $$;
GRANT EXECUTE ON FUNCTION app.seed_home_categories(uuid) TO ledger_app;

-- ---------------------------------------------------------------------------
-- 3. Home workspace facts, one row per tax year
-- ---------------------------------------------------------------------------
CREATE TABLE home_office_facts (
  business_id        uuid NOT NULL REFERENCES businesses(id),
  tax_year           integer NOT NULL CHECK (tax_year BETWEEN 2000 AND 2100),
  -- Floor area (sq ft) used for the business, and of the whole home.
  workspace_sq_ft    integer CHECK (workspace_sq_ft > 0 AND workspace_sq_ft <= 100000),
  home_sq_ft         integer CHECK (home_sq_ft > 0 AND home_sq_ft <= 100000),
  months_used        integer CHECK (months_used BETWEEN 1 AND 12),
  -- Used only for the business? NULL = not sure. Whether it qualifies is the preparer's call.
  used_only_for_business boolean,
  note               text CHECK (length(note) <= 1000),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  updated_by         uuid REFERENCES auth.users(id),
  PRIMARY KEY (business_id, tax_year),
  CHECK (workspace_sq_ft IS NULL OR home_sq_ft IS NULL OR workspace_sq_ft <= home_sq_ft)
);
CREATE TRIGGER touch BEFORE UPDATE ON home_office_facts FOR EACH ROW EXECUTE FUNCTION app.touch();
ALTER TABLE home_office_facts ENABLE ROW LEVEL SECURITY;
CREATE POLICY home_office_facts_select ON home_office_facts FOR SELECT USING (app.is_member(business_id));
CREATE POLICY home_office_facts_insert ON home_office_facts FOR INSERT WITH CHECK (app.can_write(business_id));
CREATE POLICY home_office_facts_update ON home_office_facts FOR UPDATE USING (app.can_write(business_id));
GRANT SELECT, INSERT, UPDATE ON home_office_facts TO ledger_app;
SELECT app.audit_table('home_office_facts');

-- ---------------------------------------------------------------------------
-- 4. Mileage log. A trip is never deleted; a mistake is voided.
-- ---------------------------------------------------------------------------
CREATE TABLE mileage_trips (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id),
  trip_date   date NOT NULL,
  miles       numeric(7, 1) NOT NULL CHECK (miles > 0 AND miles <= 10000),
  -- Where and why, e.g. "Client home visit, north side". No client health details.
  purpose     text NOT NULL CHECK (length(btrim(purpose)) BETWEEN 1 AND 200),
  created_by  uuid NOT NULL REFERENCES auth.users(id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  voided_at   timestamptz
);
CREATE INDEX mileage_trips_business_date ON mileage_trips (business_id, trip_date);
ALTER TABLE mileage_trips ENABLE ROW LEVEL SECURITY;
CREATE POLICY mileage_trips_select ON mileage_trips FOR SELECT USING (app.is_member(business_id));
CREATE POLICY mileage_trips_insert ON mileage_trips FOR INSERT
  WITH CHECK (app.can_write(business_id) AND created_by = app.current_user_id());
CREATE POLICY mileage_trips_update ON mileage_trips FOR UPDATE USING (app.can_write(business_id));
GRANT SELECT, INSERT ON mileage_trips TO ledger_app;
GRANT UPDATE (voided_at) ON mileage_trips TO ledger_app;
SELECT app.audit_table('mileage_trips');
