-- 0020_business_types
-- Balance started as bookkeeping for massage and wellness centers. The ledger
-- underneath fits any appointment business (services, tips, retail, gift
-- cards, packages, sales tax), so onboarding now asks what kind of business it
-- is and seeds a category list worded for it.
--
--   1. business_profiles.business_type, answered first in onboarding.
--      Businesses that already exist were seeded with the wellness list, so
--      they are wellness.
--   2. app.category_template(type): one shared list plus a few categories and
--      names per type. The old app.default_category_template() is the
--      wellness list, unchanged apart from one new category every type gets:
--      rent paid for a room, chair or booth in someone else's space.
--   3. app.purpose_template(type): which category each kind of payment line
--      lands in. Only the service line differs by type.
--   4. app.seed_default_categories reads the business's type, and a new
--      app.create_business overload takes it. The old three-argument form
--      still creates a wellness business.
--
-- TAX-LINE MAPPING IS STILL A PLACEHOLDER for every type, as in 0006.
-- No platform names appear here.

-- ---------------------------------------------------------------------------
-- 1. What kind of business
-- ---------------------------------------------------------------------------
CREATE TYPE business_type AS ENUM ('wellness', 'hair', 'beauty', 'fitness', 'other');

ALTER TABLE business_profiles ADD COLUMN business_type business_type NOT NULL DEFAULT 'wellness';

-- ---------------------------------------------------------------------------
-- 2. Category list per type
-- ---------------------------------------------------------------------------
-- base: every category, with the types it is for (NULL = all of them).
-- names: a type's own name for a shared category.
CREATE FUNCTION app.category_template(p_type business_type)
RETURNS TABLE (template_key text, name text, type category_type, on_pnl boolean,
               sort_order int, sched_c_line text, sched_c_label text)
LANGUAGE sql IMMUTABLE AS $$
  WITH base (template_key, name, type, on_pnl, sort_order, sched_c_line, sched_c_label, only_for) AS (VALUES
    -- Income: services, by type
    ('inc_massage',        'Massage services',                    'income'::category_type, true, 100, '1', 'Gross receipts', ARRAY['wellness']),
    ('inc_wellness',       'Other wellness services',             'income',    true, 110, '1',   'Gross receipts', ARRAY['wellness']),
    ('inc_hair',           'Haircuts and styling',                'income',    true, 100, '1',   'Gross receipts', ARRAY['hair']),
    ('inc_hair_color',     'Color and chemical services',         'income',    true, 110, '1',   'Gross receipts', ARRAY['hair']),
    ('inc_beauty',         'Beauty services',                     'income',    true, 100, '1',   'Gross receipts', ARRAY['beauty']),
    ('inc_beauty_addons',  'Add-ons and enhancements',            'income',    true, 110, '1',   'Gross receipts', ARRAY['beauty']),
    ('inc_classes',        'Classes and drop-ins',                'income',    true, 100, '1',   'Gross receipts', ARRAY['fitness']),
    ('inc_training',       'Private sessions',                    'income',    true, 110, '1',   'Gross receipts', ARRAY['fitness']),
    ('inc_services',       'Services',                            'income',    true, 100, '1',   'Gross receipts', ARRAY['other']),
    ('inc_services_other', 'Other services',                      'income',    true, 110, '1',   'Gross receipts', ARRAY['other']),
    -- Income: everyone
    ('inc_retail',         'Retail product sales',                'income',    true, 120, '1',   'Gross receipts', NULL::text[]),
    ('inc_packages',       'Package and membership revenue',      'income',    true, 130, '1',   'Gross receipts', NULL),
    ('inc_gift_redeemed',  'Gift card revenue (redeemed)',        'income',    true, 140, '1',   'Gross receipts', NULL),
    ('inc_discounts',      'Discounts given',                     'income',    true, 150, '2',   'Returns and allowances', NULL),
    ('inc_refunds',        'Refunds to clients',                  'income',    true, 160, '2',   'Returns and allowances', NULL),
    ('inc_room_rent',      'Room rent from practitioners',        'income',    true, 170, '6',   'Other income', NULL),
    ('inc_other',          'Other income',                        'income',    true, 190, '6',   'Other income', NULL),
    -- Cost of goods sold
    ('cogs_retail',        'Cost of retail products sold',        'expense',   true, 200, '4',   'Cost of goods sold', NULL),
    -- Expenses
    ('exp_advertising',    'Advertising and marketing',           'expense',   true, 300, '8',   'Advertising', NULL),
    ('exp_vehicle',        'Vehicle expenses',                    'expense',   true, 305, '9',   'Car and truck expenses', NULL),
    ('exp_processor_fees', 'Card processing fees',                'expense',   true, 310, '10',  'Commissions and fees', NULL),
    ('exp_contractors',    'Contract practitioners',              'expense',   true, 315, '11',  'Contract labor', NULL),
    ('exp_depreciation',   'Depreciation',                        'expense',   true, 320, '13',  'Depreciation', NULL),
    ('exp_insurance',      'Business and liability insurance',    'expense',   true, 325, '15',  'Insurance (other than health)', NULL),
    ('exp_interest',       'Interest on business loans',          'expense',   true, 330, '16b', 'Interest (other)', NULL),
    ('exp_professional',   'Accounting and legal',                'expense',   true, 335, '17',  'Legal and professional services', NULL),
    ('exp_office',         'Office supplies',                     'expense',   true, 340, '18',  'Office expense', NULL),
    ('exp_software',       'Software and subscriptions',          'expense',   true, 345, '18',  'Office expense', NULL),
    ('exp_equip_rent',     'Equipment rental',                    'expense',   true, 350, '20a', 'Rent: vehicles, machinery, equipment', NULL),
    ('exp_rent',           'Rent',                                'expense',   true, 355, '20b', 'Rent: other business property', NULL),
    ('exp_booth_rent',     'Room rent paid to another center',    'expense',   true, 357, '20b', 'Rent: other business property', NULL),
    ('exp_repairs',        'Repairs and maintenance',             'expense',   true, 360, '21',  'Repairs and maintenance', NULL),
    ('exp_supplies',       'Treatment supplies (oils, lotions)',  'expense',   true, 365, '22',  'Supplies', NULL),
    ('exp_tools',          'Tools and small equipment',           'expense',   true, 367, '22',  'Supplies', ARRAY['hair', 'beauty']),
    ('exp_licenses',       'Licenses and permits',                'expense',   true, 370, '23',  'Taxes and licenses', NULL),
    ('exp_payroll_tax',    'Payroll taxes',                       'expense',   true, 375, '23',  'Taxes and licenses', NULL),
    ('exp_travel',         'Travel',                              'expense',   true, 380, '24a', 'Travel', NULL),
    ('exp_meals',          'Business meals',                      'expense',   true, 385, '24b', 'Deductible meals', NULL),
    ('exp_utilities',      'Utilities',                           'expense',   true, 390, '25',  'Utilities', NULL),
    ('exp_phone',          'Phone and internet',                  'expense',   true, 395, '25',  'Utilities', NULL),
    ('exp_wages',          'Wages',                               'expense',   true, 400, '26',  'Wages', NULL),
    ('exp_linens',         'Linens and laundry',                  'expense',   true, 405, '27a', 'Other expenses', NULL),
    ('exp_cleaning',       'Cleaning and janitorial',             'expense',   true, 410, '27a', 'Other expenses', NULL),
    ('exp_education',      'Continuing education',                'expense',   true, 415, '27a', 'Other expenses', NULL),
    ('exp_music',          'Music licensing',                     'expense',   true, 418, '27a', 'Other expenses', ARRAY['fitness']),
    ('exp_bank_fees',      'Bank fees',                           'expense',   true, 420, '27a', 'Other expenses', NULL),
    ('exp_other',          'Other expenses',                      'expense',   true, 490, '27a', 'Other expenses', NULL),
    -- Not on the P&L
    ('liab_tips',          'Tips owed to practitioners',          'liability', false, 600, NULL, NULL, NULL),
    ('liab_sales_tax',     'Sales tax collected',                 'liability', false, 610, NULL, NULL, NULL),
    ('liab_gift_cards',    'Gift cards outstanding',              'liability', false, 620, NULL, NULL, NULL),
    ('liab_packages',      'Packages unredeemed',                 'liability', false, 630, NULL, NULL, NULL),
    ('liab_loans',         'Loan principal',                      'liability', false, 640, NULL, NULL, NULL),
    ('asset_equipment',    'Equipment purchases',                 'asset',     false, 700, NULL, NULL, NULL),
    ('asset_transfer',     'Transfers between own accounts',      'asset',     false, 710, NULL, NULL, NULL),
    ('eq_contributions',   'Owner contributions',                 'equity',    false, 800, NULL, NULL, NULL),
    ('eq_draws',           'Owner draws',                         'equity',    false, 810, NULL, NULL, NULL),
    ('eq_estimated_tax',   'Estimated tax payments',              'equity',    false, 820, NULL, NULL, NULL)
  ),
  names (business_type, template_key, name) AS (VALUES
    ('hair',    'inc_room_rent',   'Chair rent from stylists'),
    ('hair',    'exp_contractors', 'Contract stylists'),
    ('hair',    'exp_booth_rent',  'Booth or chair rent paid'),
    ('hair',    'exp_supplies',    'Color, chemicals and back-bar supplies'),
    ('hair',    'exp_tools',       'Tools (shears, dryers, irons)'),
    ('hair',    'exp_linens',      'Towels, capes and laundry'),
    ('hair',    'exp_education',   'Classes and education'),
    ('hair',    'liab_tips',       'Tips owed to stylists'),
    ('beauty',  'inc_room_rent',   'Booth rent from technicians'),
    ('beauty',  'exp_contractors', 'Contract technicians'),
    ('beauty',  'exp_booth_rent',  'Booth or suite rent paid'),
    ('beauty',  'exp_supplies',    'Service supplies (polish, lash, wax)'),
    ('beauty',  'exp_linens',      'Towels and laundry'),
    ('beauty',  'exp_education',   'Classes and education'),
    ('beauty',  'liab_tips',       'Tips owed to technicians'),
    ('fitness', 'inc_packages',    'Class pack and membership revenue'),
    ('fitness', 'inc_room_rent',   'Studio rent from instructors'),
    ('fitness', 'exp_contractors', 'Contract instructors'),
    ('fitness', 'exp_booth_rent',  'Studio time rented from others'),
    ('fitness', 'exp_supplies',    'Class supplies (mats, props)'),
    ('fitness', 'exp_linens',      'Towels and laundry'),
    ('fitness', 'exp_education',   'Certifications and training'),
    ('fitness', 'liab_packages',   'Class packs unredeemed'),
    ('fitness', 'liab_tips',       'Tips owed to instructors'),
    ('other',   'inc_room_rent',   'Space rent from others'),
    ('other',   'exp_contractors', 'Contract workers'),
    ('other',   'exp_booth_rent',  'Space rent paid to others'),
    ('other',   'exp_supplies',    'Supplies used in services'),
    ('other',   'liab_tips',       'Tips owed to staff')
  )
  SELECT b.template_key, coalesce(n.name, b.name), b.type, b.on_pnl, b.sort_order, b.sched_c_line, b.sched_c_label
    FROM base b
    LEFT JOIN names n ON n.business_type = p_type::text AND n.template_key = b.template_key
   WHERE b.only_for IS NULL OR p_type::text = ANY (b.only_for)
$$;

-- The wellness list, for anything that still asks for "the" default list.
CREATE OR REPLACE FUNCTION app.default_category_template()
RETURNS TABLE (template_key text, name text, type category_type, on_pnl boolean,
               sort_order int, sched_c_line text, sched_c_label text)
LANGUAGE sql IMMUTABLE AS $$
  SELECT * FROM app.category_template('wellness')
$$;

-- ---------------------------------------------------------------------------
-- 3. Default category per purpose, per type
-- ---------------------------------------------------------------------------
CREATE FUNCTION app.purpose_template(p_type business_type)
RETURNS TABLE (purpose text, template_key text)
LANGUAGE sql IMMUTABLE AS $$
  SELECT * FROM (VALUES
    ('payment_line:service', CASE p_type
                               WHEN 'hair' THEN 'inc_hair'
                               WHEN 'beauty' THEN 'inc_beauty'
                               WHEN 'fitness' THEN 'inc_classes'
                               WHEN 'other' THEN 'inc_services'
                               ELSE 'inc_massage' END),
    ('payment_line:product',        'inc_retail'),
    ('payment_line:tip',            'liab_tips'),
    ('payment_line:sales_tax',      'liab_sales_tax'),
    ('payment_line:discount',       'inc_discounts'),
    ('payment_line:gift_card_sale', 'liab_gift_cards'),
    ('payment_line:package_sale',   'liab_packages'),
    ('payment_line:room_rent',      'inc_room_rent'),
    ('fee:processor',               'exp_processor_fees'),
    ('expense:uncategorized_review','exp_other')
  ) AS t (purpose, template_key)
$$;

CREATE OR REPLACE FUNCTION app.default_purpose_template()
RETURNS TABLE (purpose text, template_key text)
LANGUAGE sql IMMUTABLE AS $$
  SELECT * FROM app.purpose_template('wellness')
$$;

-- ---------------------------------------------------------------------------
-- 4. Seeding follows the business's type
-- ---------------------------------------------------------------------------
-- Adds any of its type's categories the business doesn't have yet. Safe to
-- run again; never changes a category the business already has.
CREATE OR REPLACE FUNCTION app.seed_default_categories(b uuid) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  et entity_type;
  bt business_type;
  added integer;
BEGIN
  IF NOT app.is_owner(b) THEN
    RAISE EXCEPTION 'Only an owner of this business can seed categories';
  END IF;
  SELECT entity_type INTO et FROM businesses WHERE id = b;
  SELECT coalesce(p.business_type, 'wellness') INTO bt FROM business_profiles p WHERE p.business_id = b;
  bt := coalesce(bt, 'wellness');

  INSERT INTO categories (business_id, template_key, name, type, on_pnl, sort_order,
                          tax_line_code, tax_line_label, tax_line_is_placeholder)
  SELECT b, t.template_key, t.name, t.type, t.on_pnl, t.sort_order,
         CASE WHEN et IN ('sole_proprietor', 'single_member_llc') AND t.sched_c_line IS NOT NULL
              THEN 'sched_c:' || t.sched_c_line END,
         CASE WHEN et IN ('sole_proprietor', 'single_member_llc') AND t.sched_c_line IS NOT NULL
              THEN 'Schedule C line ' || t.sched_c_line || ': ' || t.sched_c_label END,
         true
    FROM app.category_template(bt) t
  ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS added = ROW_COUNT;

  INSERT INTO category_defaults (business_id, purpose, category_id)
  SELECT b, d.purpose, c.id
    FROM app.purpose_template(bt) d
    JOIN categories c ON c.business_id = b AND c.template_key = d.template_key
  ON CONFLICT DO NOTHING;

  RETURN added;
END $$;

-- Onboarding with the business type. The profile row carries the type before
-- the categories are seeded, so the seed picks the right list.
CREATE FUNCTION app.create_business(p_name text, p_entity_type entity_type, p_time_zone text, p_business_type business_type)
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
  INSERT INTO business_profiles (business_id, business_type, updated_by)
  VALUES (b, coalesce(p_business_type, 'wellness'), app.current_user_id());
  INSERT INTO memberships (business_id, user_id, role) VALUES (b, app.current_user_id(), 'owner');
  PERFORM set_config('app.business_id', b::text, true);
  PERFORM app.seed_default_categories(b);
  RETURN b;
END $$;

-- The three-argument form keeps working and makes a wellness business.
CREATE OR REPLACE FUNCTION app.create_business(p_name text, p_entity_type entity_type, p_time_zone text)
RETURNS uuid
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT app.create_business(p_name, p_entity_type, p_time_zone, 'wellness'::business_type)
$$;

GRANT EXECUTE ON FUNCTION app.create_business(text, entity_type, text, business_type) TO ledger_app;
