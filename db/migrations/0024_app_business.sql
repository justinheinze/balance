-- 0024_app_business
-- A sixth business type: apps, software and digital products. The ledger is
-- the same; what changes is the starting category list and a few new kinds of
-- sale and fee, because app money arrives differently from a front desk:
--
--   * stores and resellers sell on the business's behalf, collect the tax,
--     keep a commission and pay out the rest once a month or so;
--   * a payment processor on the business's own site works like a card
--     processor, but what it sells is a download, a licence or a subscription.
--
--   1. business_type 'software'.
--   2. Payment line kinds for digital sales (one-time, in-app, subscription)
--      and for tax a store or reseller collected (store_tax). Fees gain a
--      kind too, through new category purposes, so a store's commission and
--      the tax it kept don't land in "Card processing fees".
--   3. app.category_template gains a "not for" list, so a type can leave out
--      shared categories that make no sense for it (room rent, tips, gift
--      cards, linens for an app business). The software list is added.
--   4. app.purpose_template maps the new kinds. Types other than software
--      have no category for them, so such a line would arrive uncategorized
--      and go to the Inbox, as any unknown line does.
--
-- New enum values can't be used in the transaction that adds them, so the
-- checks below compare kind::text and the templates compare type::text.
--
-- TAX-LINE MAPPING IS STILL A PLACEHOLDER for every type, as in 0006.
-- No platform names appear here.

-- ---------------------------------------------------------------------------
-- 1. The type
-- ---------------------------------------------------------------------------
ALTER TYPE business_type ADD VALUE IF NOT EXISTS 'software';

-- ---------------------------------------------------------------------------
-- 2. Line kinds and the checks that list kinds
-- ---------------------------------------------------------------------------
ALTER TYPE payment_line_kind ADD VALUE IF NOT EXISTS 'digital_sale';
ALTER TYPE payment_line_kind ADD VALUE IF NOT EXISTS 'in_app_purchase';
ALTER TYPE payment_line_kind ADD VALUE IF NOT EXISTS 'subscription';
ALTER TYPE payment_line_kind ADD VALUE IF NOT EXISTS 'store_tax';

-- Digital sales on the business's own site can be taxable, like services and
-- products. Tax a store collected never is: it was never the business's to
-- collect.
ALTER TABLE payment_lines DROP CONSTRAINT payment_lines_taxable_kind;
ALTER TABLE payment_lines ADD CONSTRAINT payment_lines_taxable_kind
  CHECK (taxable IS NULL OR kind::text IN ('service', 'product', 'discount', 'digital_sale', 'in_app_purchase', 'subscription'));
ALTER TABLE payment_lines DROP CONSTRAINT payment_lines_rate_kind;
ALTER TABLE payment_lines ADD CONSTRAINT payment_lines_rate_kind
  CHECK (sales_tax_rate_id IS NULL
         OR kind = 'sales_tax'
         OR (kind::text IN ('service', 'product', 'discount', 'digital_sale', 'in_app_purchase', 'subscription') AND taxable IS TRUE));

ALTER TABLE category_defaults DROP CONSTRAINT category_defaults_purpose_check;
ALTER TABLE category_defaults ADD CONSTRAINT category_defaults_purpose_check CHECK (purpose IN (
  'payment_line:service', 'payment_line:product', 'payment_line:tip',
  'payment_line:sales_tax', 'payment_line:discount',
  'payment_line:gift_card_sale', 'payment_line:package_sale', 'payment_line:room_rent',
  'payment_line:digital_sale', 'payment_line:in_app_purchase', 'payment_line:subscription',
  'payment_line:store_tax',
  'fee:processor', 'fee:store_commission', 'fee:reseller', 'fee:store_tax',
  'expense:uncategorized_review'));

-- ---------------------------------------------------------------------------
-- 3. Category list per type, now with "not for"
-- ---------------------------------------------------------------------------
-- base: every category, the types it is only for (NULL = all of them) and
-- the types it is not for (NULL = none). names: a type's own name for a
-- shared category.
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
    ('exp_hosting',        'Hosting and cloud services',          'expense',   true, 346, '18',  'Office expense', ARRAY['software'], NULL),
    ('exp_ai',             'AI and API usage',                    'expense',   true, 347, '18',  'Office expense', ARRAY['software'], NULL),
    ('exp_domains',        'Domains',                             'expense',   true, 348, '18',  'Office expense', ARRAY['software'], NULL),
    ('exp_equip_rent',     'Equipment rental',                    'expense',   true, 350, '20a', 'Rent: vehicles, machinery, equipment', NULL, NULL),
    ('exp_rent',           'Rent',                                'expense',   true, 355, '20b', 'Rent: other business property', NULL, NULL),
    ('exp_booth_rent',     'Room rent paid to another center',    'expense',   true, 357, '20b', 'Rent: other business property', NULL, ARRAY['software']),
    ('exp_repairs',        'Repairs and maintenance',             'expense',   true, 360, '21',  'Repairs and maintenance', NULL, NULL),
    ('exp_supplies',       'Treatment supplies (oils, lotions)',  'expense',   true, 365, '22',  'Supplies', NULL, NULL),
    ('exp_tools',          'Tools and small equipment',           'expense',   true, 367, '22',  'Supplies', ARRAY['hair', 'beauty', 'software'], NULL),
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
    ('software', 'asset_equipment',    'Computers and equipment')
  )
  SELECT b.template_key, coalesce(n.name, b.name), b.type, b.on_pnl, b.sort_order, b.sched_c_line, b.sched_c_label
    FROM base b
    LEFT JOIN names n ON n.business_type = p_type::text AND n.template_key = b.template_key
   WHERE (b.only_for IS NULL OR p_type::text = ANY (b.only_for))
     AND (b.not_for IS NULL OR NOT p_type::text = ANY (b.not_for))
$$;

-- ---------------------------------------------------------------------------
-- 4. Default category per purpose, per type
-- ---------------------------------------------------------------------------
-- A purpose whose category the type doesn't have is skipped when seeding,
-- so a hair salon has no default for subscriptions and an app business has
-- none for tips.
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
-- app.seed_default_categories (0020) already reads both templates by the
-- business's type and joins purposes to the categories it has, so it needs
-- no change.
