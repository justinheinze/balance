-- 0013_practitioners
-- Practitioners and contractors: how each one is paid, whether a W-9 is on
-- file (yes or no only: Balance never stores tax ID numbers), and room rent
-- from practitioners who rent a room. Contractor payments and tip payouts
-- are ordinary expenses naming the practitioner as the payee.

-- Room rent a practitioner pays the business. Not a sale.
ALTER TYPE payment_line_kind ADD VALUE IF NOT EXISTS 'room_rent';

-- How a practitioner is paid. Set by the business on the Practitioners
-- screen; whether that classification is right is a question for the preparer.
CREATE TYPE pay_arrangement AS ENUM ('employee', 'contractor', 'room_renter');

ALTER TABLE parties
  ADD COLUMN pay_arrangement pay_arrangement,
  ADD COLUMN w9_on_file boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT parties_pay_arrangement_type CHECK (pay_arrangement IS NULL OR type = 'practitioner'),
  ADD CONSTRAINT parties_w9_type CHECK (NOT w9_on_file OR type IN ('vendor', 'practitioner'));

-- ---------------------------------------------------------------------------
-- Default categories gain room rent income.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.default_category_template()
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
    ('inc_room_rent',      'Room rent from practitioners',        'income',    true, 170, '6',   'Other income'),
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
CREATE OR REPLACE FUNCTION app.default_purpose_template()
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
    ('payment_line:room_rent',      'inc_room_rent'),
    ('fee:processor',               'exp_processor_fees'),
    ('expense:uncategorized_review','exp_other')
  ) AS t
$$;

ALTER TABLE category_defaults DROP CONSTRAINT category_defaults_purpose_check;
ALTER TABLE category_defaults ADD CONSTRAINT category_defaults_purpose_check CHECK (purpose IN (
  'payment_line:service', 'payment_line:product', 'payment_line:tip',
  'payment_line:sales_tax', 'payment_line:discount',
  'payment_line:gift_card_sale', 'payment_line:package_sale', 'payment_line:room_rent',
  'fee:processor', 'expense:uncategorized_review'));

-- Businesses that already exist get the new category and its default.
INSERT INTO categories (business_id, template_key, name, type, on_pnl, sort_order,
                        tax_line_code, tax_line_label, tax_line_is_placeholder)
SELECT b.id, t.template_key, t.name, t.type, t.on_pnl, t.sort_order,
       CASE WHEN b.entity_type IN ('sole_proprietor', 'single_member_llc') THEN 'sched_c:' || t.sched_c_line END,
       CASE WHEN b.entity_type IN ('sole_proprietor', 'single_member_llc') THEN 'Schedule C line ' || t.sched_c_line || ': ' || t.sched_c_label END,
       true
  FROM businesses b CROSS JOIN app.default_category_template() t
 WHERE t.template_key = 'inc_room_rent'
ON CONFLICT DO NOTHING;

INSERT INTO category_defaults (business_id, purpose, category_id)
SELECT c.business_id, 'payment_line:room_rent', c.id
  FROM categories c WHERE c.template_key = 'inc_room_rent'
ON CONFLICT DO NOTHING;
