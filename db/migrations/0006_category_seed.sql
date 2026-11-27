-- 0006_category_seed
-- Default chart of accounts for a massage and wellness business, default
-- categories per line kind, and the onboarding function that creates a
-- business with all of it.
--
-- TAX-LINE MAPPING IS A PLACEHOLDER. The Schedule C line numbers below are a
-- starting point for a sole proprietor or single-member LLC, for the owner
-- and preparer to review. Every seeded mapping has
-- tax_line_is_placeholder = true until someone edits it. Businesses with
-- other entity types get no tax line at all, to be filled in by the preparer.

-- Stable key per seeded category so later template updates can find it.
ALTER TABLE categories ADD COLUMN template_key text;
ALTER TABLE categories ADD CONSTRAINT categories_template_key UNIQUE (business_id, template_key);

-- Once someone edits the mapping, it is no longer a placeholder.
CREATE FUNCTION app.tax_line_edited() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.tax_line_code, NEW.tax_line_label) IS DISTINCT FROM (OLD.tax_line_code, OLD.tax_line_label)
     AND NEW.tax_line_is_placeholder = OLD.tax_line_is_placeholder THEN
    NEW.tax_line_is_placeholder := false;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER tax_line_edited BEFORE UPDATE ON categories
  FOR EACH ROW EXECUTE FUNCTION app.tax_line_edited();

-- ---------------------------------------------------------------------------
-- Default category per purpose. The normalizer uses these when a source does
-- not say which category a line belongs to.
-- ---------------------------------------------------------------------------
CREATE TABLE category_defaults (
  business_id  uuid NOT NULL REFERENCES businesses(id),
  purpose      text NOT NULL CHECK (purpose IN (
                 'payment_line:service', 'payment_line:product', 'payment_line:tip',
                 'payment_line:sales_tax', 'payment_line:discount',
                 'payment_line:gift_card_sale', 'payment_line:package_sale',
                 'fee:processor', 'expense:uncategorized_review')),
  category_id  uuid NOT NULL,
  PRIMARY KEY (business_id, purpose),
  FOREIGN KEY (business_id, category_id) REFERENCES categories (business_id, id)
);
ALTER TABLE category_defaults ENABLE ROW LEVEL SECURITY;
CREATE POLICY category_defaults_select ON category_defaults FOR SELECT USING (app.is_member(business_id));
CREATE POLICY category_defaults_insert ON category_defaults FOR INSERT WITH CHECK (app.can_write(business_id));
CREATE POLICY category_defaults_update ON category_defaults FOR UPDATE USING (app.can_write(business_id));
GRANT SELECT, INSERT, UPDATE ON category_defaults TO ledger_app;

-- ---------------------------------------------------------------------------
-- The template. Columns: key, name, type, on_pnl, Schedule C line, label.
-- ---------------------------------------------------------------------------
CREATE FUNCTION app.default_category_template()
RETURNS TABLE (template_key text, name text, type category_type, on_pnl boolean,
               sort_order int, sched_c_line text, sched_c_label text)
LANGUAGE sql IMMUTABLE AS $$
  SELECT * FROM (VALUES
    -- Income
    ('inc_massage',        'Massage services',                    'income'::category_type,  true, 100, '1',   'Gross receipts'),
    ('inc_wellness',       'Other wellness services',             'income',    true, 110, '1',   'Gross receipts'),
    ('inc_retail',         'Retail product sales',                'income',    true, 120, '1',   'Gross receipts'),
    ('inc_packages',       'Package and membership revenue',      'income',    true, 130, '1',   'Gross receipts'),
    ('inc_gift_redeemed',  'Gift card revenue (redeemed)',        'income',    true, 140, '1',   'Gross receipts'),
    ('inc_discounts',      'Discounts given',                     'income',    true, 150, '2',   'Returns and allowances'),
    ('inc_refunds',        'Refunds to clients',                  'income',    true, 160, '2',   'Returns and allowances'),
    ('inc_other',          'Other income',                        'income',    true, 190, '6',   'Other income'),
    -- Cost of goods sold
    ('cogs_retail',        'Cost of retail products sold',        'expense',   true, 200, '4',   'Cost of goods sold'),
    -- Expenses
    ('exp_advertising',    'Advertising and marketing',           'expense',   true, 300, '8',   'Advertising'),
    ('exp_vehicle',        'Vehicle expenses',                    'expense',   true, 305, '9',   'Car and truck expenses'),
    ('exp_processor_fees', 'Card processing fees',                'expense',   true, 310, '10',  'Commissions and fees'),
    ('exp_contractors',    'Contract practitioners',              'expense',   true, 315, '11',  'Contract labor'),
    ('exp_depreciation',   'Depreciation',                        'expense',   true, 320, '13',  'Depreciation'),
    ('exp_insurance',      'Business and liability insurance',    'expense',   true, 325, '15',  'Insurance (other than health)'),
    ('exp_interest',       'Interest on business loans',          'expense',   true, 330, '16b', 'Interest (other)'),
    ('exp_professional',   'Accounting and legal',                'expense',   true, 335, '17',  'Legal and professional services'),
    ('exp_office',         'Office supplies',                     'expense',   true, 340, '18',  'Office expense'),
    ('exp_software',       'Software and subscriptions',          'expense',   true, 345, '18',  'Office expense'),
    ('exp_equip_rent',     'Equipment rental',                    'expense',   true, 350, '20a', 'Rent: vehicles, machinery, equipment'),
    ('exp_rent',           'Rent',                                'expense',   true, 355, '20b', 'Rent: other business property'),
    ('exp_repairs',        'Repairs and maintenance',             'expense',   true, 360, '21',  'Repairs and maintenance'),
    ('exp_supplies',       'Treatment supplies (oils, lotions)',  'expense',   true, 365, '22',  'Supplies'),
    ('exp_licenses',       'Licenses and permits',                'expense',   true, 370, '23',  'Taxes and licenses'),
    ('exp_payroll_tax',    'Payroll taxes',                       'expense',   true, 375, '23',  'Taxes and licenses'),
    ('exp_travel',         'Travel',                              'expense',   true, 380, '24a', 'Travel'),
    ('exp_meals',          'Business meals',                      'expense',   true, 385, '24b', 'Deductible meals'),
    ('exp_utilities',      'Utilities',                           'expense',   true, 390, '25',  'Utilities'),
    ('exp_phone',          'Phone and internet',                  'expense',   true, 395, '25',  'Utilities'),
    ('exp_wages',          'Wages',                               'expense',   true, 400, '26',  'Wages'),
    ('exp_linens',         'Linens and laundry',                  'expense',   true, 405, '27a', 'Other expenses'),
    ('exp_cleaning',       'Cleaning and janitorial',             'expense',   true, 410, '27a', 'Other expenses'),
    ('exp_education',      'Continuing education',                'expense',   true, 415, '27a', 'Other expenses'),
    ('exp_bank_fees',      'Bank fees',                           'expense',   true, 420, '27a', 'Other expenses'),
    ('exp_other',          'Other expenses',                      'expense',   true, 490, '27a', 'Other expenses'),
    -- Not on the P&L
    ('liab_tips',          'Tips owed to practitioners',          'liability', false, 600, NULL, NULL),
    ('liab_sales_tax',     'Sales tax collected',                 'liability', false, 610, NULL, NULL),
    ('liab_gift_cards',    'Gift cards outstanding',              'liability', false, 620, NULL, NULL),
    ('liab_packages',      'Packages unredeemed',                 'liability', false, 630, NULL, NULL),
    ('liab_loans',         'Loan principal',                      'liability', false, 640, NULL, NULL),
    ('asset_equipment',    'Equipment purchases',                 'asset',     false, 700, NULL, NULL),
    ('asset_transfer',     'Transfers between own accounts',      'asset',     false, 710, NULL, NULL),
    ('eq_contributions',   'Owner contributions',                 'equity',    false, 800, NULL, NULL),
    ('eq_draws',           'Owner draws',                         'equity',    false, 810, NULL, NULL)
  ) AS t
$$;

-- Default category per purpose, by template key.
CREATE FUNCTION app.default_purpose_template()
RETURNS TABLE (purpose text, template_key text)
LANGUAGE sql IMMUTABLE AS $$
  SELECT * FROM (VALUES
    ('payment_line:service',        'inc_massage'),
    ('payment_line:product',        'inc_retail'),
    ('payment_line:tip',            'liab_tips'),
    ('payment_line:sales_tax',      'liab_sales_tax'),
    ('payment_line:discount',       'inc_discounts'),
    ('payment_line:gift_card_sale', 'liab_gift_cards'),
    ('payment_line:package_sale',   'liab_packages'),
    ('fee:processor',               'exp_processor_fees'),
    ('expense:uncategorized_review','exp_other')
  ) AS t
$$;

-- Adds any template categories the business doesn't have yet. Safe to run
-- again; never changes a category the business already has.
CREATE FUNCTION app.seed_default_categories(b uuid) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  et entity_type;
  added integer;
BEGIN
  IF NOT app.is_owner(b) THEN
    RAISE EXCEPTION 'Only an owner of this business can seed categories';
  END IF;
  SELECT entity_type INTO et FROM businesses WHERE id = b;

  INSERT INTO categories (business_id, template_key, name, type, on_pnl, sort_order,
                          tax_line_code, tax_line_label, tax_line_is_placeholder)
  SELECT b, t.template_key, t.name, t.type, t.on_pnl, t.sort_order,
         CASE WHEN et IN ('sole_proprietor', 'single_member_llc') AND t.sched_c_line IS NOT NULL
              THEN 'sched_c:' || t.sched_c_line END,
         CASE WHEN et IN ('sole_proprietor', 'single_member_llc') AND t.sched_c_line IS NOT NULL
              THEN 'Schedule C line ' || t.sched_c_line || ': ' || t.sched_c_label END,
         true
    FROM app.default_category_template() t
  ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS added = ROW_COUNT;

  INSERT INTO category_defaults (business_id, purpose, category_id)
  SELECT b, d.purpose, c.id
    FROM app.default_purpose_template() d
    JOIN categories c ON c.business_id = b AND c.template_key = d.template_key
  ON CONFLICT DO NOTHING;

  RETURN added;
END $$;

-- ---------------------------------------------------------------------------
-- Onboarding: the only way to create a business. The signed-in user becomes
-- its owner, and the business gets tax settings (all placeholders) and the
-- default categories.
-- ---------------------------------------------------------------------------
CREATE FUNCTION app.create_business(p_name text, p_entity_type entity_type, p_time_zone text)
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
  INSERT INTO memberships (business_id, user_id, role) VALUES (b, app.current_user_id(), 'owner');
  -- Select the new business for the rest of this transaction so the owner
  -- check in seed_default_categories passes.
  PERFORM set_config('app.business_id', b::text, true);
  PERFORM app.seed_default_categories(b);
  RETURN b;
END $$;

GRANT EXECUTE ON FUNCTION app.create_business(text, entity_type, text) TO ledger_app;
GRANT EXECUTE ON FUNCTION app.seed_default_categories(uuid) TO ledger_app;
