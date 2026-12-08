-- 0036_kinds_of_work
-- Two changes for businesses that do more than one kind of work: a photography
-- and creative type, and a list of the other kinds of work a business does
-- (bottom of this file).
--
-- A seventh business type: photography, video, design and other creative
-- client work. It keeps every shared category (sessions are booked like
-- appointments, and packages, gift cards and prints all happen), adds its own
-- two income categories, and renames the shared ones in its own words.
--
-- 0035 is invoicing, built alongside this; nothing here depends on it.
--
-- TAX-LINE MAPPING IS STILL A PLACEHOLDER for every type, as in 0006.
-- No platform names appear here.

ALTER TYPE business_type ADD VALUE IF NOT EXISTS 'creative';

-- Both templates compare the type as text, so the new value can be used in
-- the same migration that adds it.
CREATE OR REPLACE FUNCTION app.category_template(p_type business_type)
RETURNS TABLE (template_key text, name text, type category_type, on_pnl boolean,
               sort_order int, sched_c_line text, sched_c_label text)
LANGUAGE sql IMMUTABLE AS $$
  WITH base (template_key, name, type, on_pnl, sort_order, sched_c_line, sched_c_label, only_for, not_for) AS (VALUES
    -- Income: services, by type
    ('inc_massage',        'Massage services',                    'income'::category_type, true, 100, '1', 'Gross receipts', ARRAY['wellness'], NULL::text[]),
    ('inc_wellness',       'Other wellness services',             'income',    true, 110, '1',   'Gross receipts', ARRAY['wellness'], NULL),
    ('inc_hair',           'Haircuts and styling',                'income',    true, 100, '1',   'Gross receipts', ARRAY['hair'], NULL),
    ('inc_hair_color',     'Color and chemical services',         'income',    true, 110, '1',   'Gross receipts', ARRAY['hair'], NULL),
    ('inc_beauty',         'Beauty services',                     'income',    true, 100, '1',   'Gross receipts', ARRAY['beauty'], NULL),
    ('inc_beauty_addons',  'Add-ons and enhancements',            'income',    true, 110, '1',   'Gross receipts', ARRAY['beauty'], NULL),
    ('inc_classes',        'Classes and drop-ins',                'income',    true, 100, '1',   'Gross receipts', ARRAY['fitness'], NULL),
    ('inc_training',       'Private sessions',                    'income',    true, 110, '1',   'Gross receipts', ARRAY['fitness'], NULL),
    ('inc_services',       'Services',                            'income',    true, 100, '1',   'Gross receipts', ARRAY['other'], NULL),
    ('inc_services_other', 'Other services',                      'income',    true, 110, '1',   'Gross receipts', ARRAY['other'], NULL),
    -- Income: apps and digital products
    ('inc_digital_sales',  'App and software sales',              'income',    true, 100, '1',   'Gross receipts', ARRAY['software'], NULL),
    ('inc_in_app',         'In-app purchases',                    'income',    true, 105, '1',   'Gross receipts', ARRAY['software'], NULL),
    ('inc_subscriptions',  'Subscriptions',                       'income',    true, 110, '1',   'Gross receipts', ARRAY['software'], NULL),
    ('inc_client_work',    'Client and consulting work',          'income',    true, 115, '1',   'Gross receipts', ARRAY['software'], NULL),
    -- Income: photography, design and other creative work
    ('inc_shoots',         'Sessions and shoots',                 'income',    true, 100, '1',   'Gross receipts', ARRAY['creative'], NULL),
    ('inc_projects',       'Design, editing and project work',    'income',    true, 110, '1',   'Gross receipts', ARRAY['creative'], NULL),
    -- Income: everyone
    ('inc_retail',         'Retail product sales',                'income',    true, 120, '1',   'Gross receipts', NULL, NULL),
    ('inc_packages',       'Package and membership revenue',      'income',    true, 130, '1',   'Gross receipts', NULL, ARRAY['software']),
    ('inc_gift_redeemed',  'Gift card revenue (redeemed)',        'income',    true, 140, '1',   'Gross receipts', NULL, ARRAY['software']),
    ('inc_discounts',      'Discounts given',                     'income',    true, 150, '2',   'Returns and allowances', NULL, NULL),
    ('inc_refunds',        'Refunds to clients',                  'income',    true, 160, '2',   'Returns and allowances', NULL, NULL),
    ('inc_room_rent',      'Room rent from practitioners',        'income',    true, 170, '6',   'Other income', NULL, ARRAY['software']),
    ('inc_other',          'Other income',                        'income',    true, 190, '6',   'Other income', NULL, NULL),
    -- Cost of goods sold
    ('cogs_retail',        'Cost of retail products sold',        'expense',   true, 200, '4',   'Cost of goods sold', NULL, NULL),
    -- Expenses
    ('exp_advertising',    'Advertising and marketing',           'expense',   true, 300, '8',   'Advertising', NULL, NULL),
    ('exp_vehicle',        'Vehicle expenses',                    'expense',   true, 305, '9',   'Car and truck expenses', NULL, NULL),
    ('exp_processor_fees', 'Card processing fees',                'expense',   true, 310, '10',  'Commissions and fees', NULL, NULL),
    ('exp_store_commission','Store commission',                   'expense',   true, 311, '10',  'Commissions and fees', ARRAY['software'], NULL),
    ('exp_reseller_fees',  'Reseller fees',                       'expense',   true, 312, '10',  'Commissions and fees', ARRAY['software'], NULL),
    ('exp_contractors',    'Contract practitioners',              'expense',   true, 315, '11',  'Contract labor', NULL, NULL),
    ('exp_depreciation',   'Depreciation',                        'expense',   true, 320, '13',  'Depreciation', NULL, NULL),
    ('exp_insurance',      'Business and liability insurance',    'expense',   true, 325, '15',  'Insurance (other than health)', NULL, NULL),
    ('exp_interest',       'Interest on business loans',          'expense',   true, 330, '16b', 'Interest (other)', NULL, NULL),
    ('exp_professional',   'Accounting and legal',                'expense',   true, 335, '17',  'Legal and professional services', NULL, NULL),
    ('exp_office',         'Office supplies',                     'expense',   true, 340, '18',  'Office expense', NULL, NULL),
    ('exp_software',       'Software and subscriptions',          'expense',   true, 345, '18',  'Office expense', NULL, NULL),
    ('exp_hosting',        'Hosting and cloud services',          'expense',   true, 346, '18',  'Office expense', ARRAY['software', 'creative'], NULL),
    ('exp_ai',             'AI and API usage',                    'expense',   true, 347, '18',  'Office expense', ARRAY['software'], NULL),
    ('exp_domains',        'Domains',                             'expense',   true, 348, '18',  'Office expense', ARRAY['software'], NULL),
    ('exp_equip_rent',     'Equipment rental',                    'expense',   true, 350, '20a', 'Rent: vehicles, machinery, equipment', NULL, NULL),
    ('exp_rent',           'Rent',                                'expense',   true, 355, '20b', 'Rent: other business property', NULL, NULL),
    ('exp_booth_rent',     'Room rent paid to another center',    'expense',   true, 357, '20b', 'Rent: other business property', NULL, ARRAY['software']),
    ('exp_repairs',        'Repairs and maintenance',             'expense',   true, 360, '21',  'Repairs and maintenance', NULL, NULL),
    ('exp_supplies',       'Treatment supplies (oils, lotions)',  'expense',   true, 365, '22',  'Supplies', NULL, NULL),
    ('exp_tools',          'Tools and small equipment',           'expense',   true, 367, '22',  'Supplies', ARRAY['hair', 'beauty', 'software', 'creative'], NULL),
    ('exp_licenses',       'Licenses and permits',                'expense',   true, 370, '23',  'Taxes and licenses', NULL, NULL),
    ('exp_dev_program',    'Developer program fees',              'expense',   true, 372, '27a', 'Other expenses', ARRAY['software'], NULL),
    ('exp_payroll_tax',    'Payroll taxes',                       'expense',   true, 375, '23',  'Taxes and licenses', NULL, NULL),
    ('exp_travel',         'Travel',                              'expense',   true, 380, '24a', 'Travel', NULL, NULL),
    ('exp_meals',          'Business meals',                      'expense',   true, 385, '24b', 'Deductible meals', NULL, NULL),
    ('exp_utilities',      'Utilities',                           'expense',   true, 390, '25',  'Utilities', NULL, NULL),
    ('exp_phone',          'Phone and internet',                  'expense',   true, 395, '25',  'Utilities', NULL, NULL),
    ('exp_wages',          'Wages',                               'expense',   true, 400, '26',  'Wages', NULL, NULL),
    ('exp_linens',         'Linens and laundry',                  'expense',   true, 405, '27a', 'Other expenses', NULL, ARRAY['software']),
    ('exp_cleaning',       'Cleaning and janitorial',             'expense',   true, 410, '27a', 'Other expenses', NULL, ARRAY['software']),
    ('exp_education',      'Continuing education',                'expense',   true, 415, '27a', 'Other expenses', NULL, NULL),
    ('exp_music',          'Music licensing',                     'expense',   true, 418, '27a', 'Other expenses', ARRAY['fitness'], NULL),
    ('exp_bank_fees',      'Bank fees',                           'expense',   true, 420, '27a', 'Other expenses', NULL, NULL),
    ('exp_other',          'Other expenses',                      'expense',   true, 490, '27a', 'Other expenses', NULL, NULL),
    -- Not on the P&L
    ('liab_tips',          'Tips owed to practitioners',          'liability', false, 600, NULL, NULL, NULL, ARRAY['software']),
    ('liab_sales_tax',     'Sales tax collected',                 'liability', false, 610, NULL, NULL, NULL, NULL),
    -- Tax a store or reseller added to the price and paid itself. It passes
    -- through the books (in the sale, out with the payout) and nets to zero.
    ('liab_store_tax',     'Taxes collected by stores and resellers', 'liability', false, 615, NULL, NULL, ARRAY['software'], NULL),
    ('liab_gift_cards',    'Gift cards outstanding',              'liability', false, 620, NULL, NULL, NULL, ARRAY['software']),
    ('liab_packages',      'Packages unredeemed',                 'liability', false, 630, NULL, NULL, NULL, ARRAY['software']),
    ('liab_loans',         'Loan principal',                      'liability', false, 640, NULL, NULL, NULL, NULL),
    ('asset_equipment',    'Equipment purchases',                 'asset',     false, 700, NULL, NULL, NULL, NULL),
    ('asset_transfer',     'Transfers between own accounts',      'asset',     false, 710, NULL, NULL, NULL, NULL),
    ('eq_contributions',   'Owner contributions',                 'equity',    false, 800, NULL, NULL, NULL, NULL),
    ('eq_draws',           'Owner draws',                         'equity',    false, 810, NULL, NULL, NULL, NULL),
    ('eq_estimated_tax',   'Estimated tax payments',              'equity',    false, 820, NULL, NULL, NULL, NULL)
  ),
  names (business_type, template_key, name) AS (VALUES
    ('hair',     'inc_room_rent',      'Chair rent from stylists'),
    ('hair',     'exp_contractors',    'Contract stylists'),
    ('hair',     'exp_booth_rent',     'Booth or chair rent paid'),
    ('hair',     'exp_supplies',       'Color, chemicals and back-bar supplies'),
    ('hair',     'exp_tools',          'Tools (shears, dryers, irons)'),
    ('hair',     'exp_linens',         'Towels, capes and laundry'),
    ('hair',     'exp_education',      'Classes and education'),
    ('hair',     'liab_tips',          'Tips owed to stylists'),
    ('beauty',   'inc_room_rent',      'Booth rent from technicians'),
    ('beauty',   'exp_contractors',    'Contract technicians'),
    ('beauty',   'exp_booth_rent',     'Booth or suite rent paid'),
    ('beauty',   'exp_supplies',       'Service supplies (polish, lash, wax)'),
    ('beauty',   'exp_linens',         'Towels and laundry'),
    ('beauty',   'exp_education',      'Classes and education'),
    ('beauty',   'liab_tips',          'Tips owed to technicians'),
    ('fitness',  'inc_packages',       'Class pack and membership revenue'),
    ('fitness',  'inc_room_rent',      'Studio rent from instructors'),
    ('fitness',  'exp_contractors',    'Contract instructors'),
    ('fitness',  'exp_booth_rent',     'Studio time rented from others'),
    ('fitness',  'exp_supplies',       'Class supplies (mats, props)'),
    ('fitness',  'exp_linens',         'Towels and laundry'),
    ('fitness',  'exp_education',      'Certifications and training'),
    ('fitness',  'liab_packages',      'Class packs unredeemed'),
    ('fitness',  'liab_tips',          'Tips owed to instructors'),
    ('other',    'inc_room_rent',      'Space rent from others'),
    ('other',    'exp_contractors',    'Contract workers'),
    ('other',    'exp_booth_rent',     'Space rent paid to others'),
    ('other',    'exp_supplies',       'Supplies used in services'),
    ('other',    'liab_tips',          'Tips owed to staff'),
    ('software', 'inc_retail',         'Physical products and merch'),
    ('software', 'cogs_retail',        'Cost of physical products sold'),
    ('software', 'inc_refunds',        'Refunds to customers'),
    ('software', 'exp_advertising',    'Advertising and app store ads'),
    ('software', 'exp_processor_fees', 'Payment processing fees'),
    ('software', 'exp_contractors',    'Contract developers and designers'),
    ('software', 'exp_software',       'Developer tools and subscriptions'),
    ('software', 'exp_rent',           'Office or coworking rent'),
    ('software', 'exp_supplies',       'Supplies'),
    ('software', 'exp_tools',          'Test devices and small equipment'),
    ('software', 'exp_education',      'Courses, books and conferences'),
    ('software', 'asset_equipment',    'Computers and equipment'),
    ('creative', 'inc_retail',         'Prints, albums and products'),
    ('creative', 'cogs_retail',        'Cost of prints and products sold'),
    ('creative', 'inc_room_rent',      'Studio rent from others'),
    ('creative', 'exp_contractors',    'Second shooters, assistants and contract help'),
    ('creative', 'exp_booth_rent',     'Studio or location rent paid'),
    ('creative', 'exp_software',       'Editing software and subscriptions'),
    ('creative', 'exp_hosting',        'Online galleries and website'),
    ('creative', 'exp_supplies',       'Props and shoot supplies'),
    ('creative', 'exp_tools',          'Small gear and accessories'),
    ('creative', 'exp_linens',         'Backdrops, wardrobe and cleaning'),
    ('creative', 'exp_education',      'Workshops and education'),
    ('creative', 'asset_equipment',    'Cameras, lenses and equipment'),
    ('creative', 'liab_tips',          'Tips owed to assistants')
  )
  SELECT b.template_key, coalesce(n.name, b.name), b.type, b.on_pnl, b.sort_order, b.sched_c_line, b.sched_c_label
    FROM base b
    LEFT JOIN names n ON n.business_type = p_type::text AND n.template_key = b.template_key
   WHERE (b.only_for IS NULL OR p_type::text = ANY (b.only_for))
     AND (b.not_for IS NULL OR NOT p_type::text = ANY (b.not_for))
$$;

CREATE OR REPLACE FUNCTION app.purpose_template(p_type business_type)
RETURNS TABLE (purpose text, template_key text)
LANGUAGE sql IMMUTABLE AS $$
  SELECT * FROM (VALUES
    ('payment_line:service', CASE p_type::text
                               WHEN 'hair' THEN 'inc_hair'
                               WHEN 'beauty' THEN 'inc_beauty'
                               WHEN 'fitness' THEN 'inc_classes'
                               WHEN 'other' THEN 'inc_services'
                               WHEN 'software' THEN 'inc_client_work'
                               WHEN 'creative' THEN 'inc_shoots'
                               ELSE 'inc_massage' END),
    ('payment_line:product',         'inc_retail'),
    ('payment_line:tip',             'liab_tips'),
    ('payment_line:sales_tax',       'liab_sales_tax'),
    ('payment_line:discount',        'inc_discounts'),
    ('payment_line:gift_card_sale',  'liab_gift_cards'),
    ('payment_line:package_sale',    'liab_packages'),
    ('payment_line:room_rent',       'inc_room_rent'),
    ('payment_line:digital_sale',    'inc_digital_sales'),
    ('payment_line:in_app_purchase', 'inc_in_app'),
    ('payment_line:subscription',    'inc_subscriptions'),
    ('payment_line:store_tax',       'liab_store_tax'),
    ('fee:processor',                'exp_processor_fees'),
    ('fee:store_commission',         'exp_store_commission'),
    ('fee:reseller',                 'exp_reseller_fees'),
    ('fee:store_tax',                'liab_store_tax'),
    ('expense:uncategorized_review', 'exp_other')
  ) AS t (purpose, template_key)
$$;

-- ---------------------------------------------------------------------------
-- Several kinds of work in one business
-- ---------------------------------------------------------------------------
-- One business (one LLC, one return) can sell apps and do photography. The
-- main type still picks the wording and the defaults; also_does lists the
-- other kinds of work, and their categories are added alongside. A shared
-- category keeps the main type's name, and a default the main type already
-- set stays, so an extra kind only fills what's missing (an app business
-- that also photographs gets Sessions and shoots; a photographer who also
-- sells apps gets app sales, store commission and store tax).
ALTER TABLE business_profiles ADD COLUMN also_does business_type[] NOT NULL DEFAULT '{}';

CREATE OR REPLACE FUNCTION app.seed_default_categories(b uuid) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  et entity_type;
  bt business_type;
  extra business_type[];
  t business_type;
  n integer;
  added integer := 0;
BEGIN
  IF NOT app.is_owner(b) THEN
    RAISE EXCEPTION 'Only an owner of this business can seed categories';
  END IF;
  SELECT entity_type INTO et FROM businesses WHERE id = b;
  SELECT coalesce(p.business_type, 'wellness'), coalesce(p.also_does, '{}') INTO bt, extra
    FROM business_profiles p WHERE p.business_id = b;
  bt := coalesce(bt, 'wellness');

  -- The main type first, so its names and defaults win.
  FOREACH t IN ARRAY (ARRAY[bt] || coalesce(extra, '{}')) LOOP
    INSERT INTO categories (business_id, template_key, name, type, on_pnl, sort_order,
                            tax_line_code, tax_line_label, tax_line_is_placeholder)
    SELECT b, c.template_key, c.name, c.type, c.on_pnl, c.sort_order,
           CASE WHEN et IN ('sole_proprietor', 'single_member_llc') AND c.sched_c_line IS NOT NULL
                THEN 'sched_c:' || c.sched_c_line END,
           CASE WHEN et IN ('sole_proprietor', 'single_member_llc') AND c.sched_c_line IS NOT NULL
                THEN 'Schedule C line ' || c.sched_c_line || ': ' || c.sched_c_label END,
           true
      FROM app.category_template(t) c
    ON CONFLICT DO NOTHING;
    GET DIAGNOSTICS n = ROW_COUNT;
    added := added + n;

    INSERT INTO category_defaults (business_id, purpose, category_id)
    SELECT b, d.purpose, c.id
      FROM app.purpose_template(t) d
      JOIN categories c ON c.business_id = b AND c.template_key = d.template_key
    ON CONFLICT DO NOTHING;
  END LOOP;

  RETURN added;
END $$;
