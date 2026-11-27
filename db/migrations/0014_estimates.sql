-- 0014_estimates
-- Quarterly estimate worksheet. The owner sets the share of profit to set
-- aside for taxes; Balance multiplies net profit by it and never works out
-- tax owed. Which periods estimates are paid on is a setting too, since
-- that depends on the entity and is for the preparer to confirm.

-- How the year is split on the worksheet. 'quarters' is four three-month
-- quarters from the start of the fiscal year. 'uneven' is Jan-Mar, Apr-May,
-- Jun-Aug and Sep-Dec, the periods many individuals' estimates cover.
CREATE TYPE estimate_periods AS ENUM ('quarters', 'uneven');

ALTER TABLE business_tax_settings
  -- Share of net profit to set aside, in basis points (2500 = 25%). Null = not set (ask my preparer).
  ADD COLUMN estimate_set_aside_bps integer CHECK (estimate_set_aside_bps BETWEEN 0 AND 10000),
  ADD COLUMN estimate_periods estimate_periods NOT NULL DEFAULT 'quarters';

ALTER TABLE business_tax_settings DROP CONSTRAINT business_tax_settings_ask_preparer_check;
ALTER TABLE business_tax_settings ADD CONSTRAINT business_tax_settings_ask_preparer_check
  CHECK (ask_preparer <@ ARRAY['entity_type', 'accounting_basis', 'tips_in_gross_receipts',
    'revenue_presentation', 'sales_tax_in_gross_receipts', 'apply_business_use_pct',
    'sales_tax_taxable_items', 'category_tax_lines', 'receipt_threshold',
    'sales_tax_filing_frequency', 'unused_balances', 'package_revenue',
    'estimate_set_aside', 'estimate_periods']);

-- ---------------------------------------------------------------------------
-- Default categories gain estimated tax payments. Off the P&L, with no tax
-- form line: how they're reported is for the preparer.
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
    ('eq_draws',           'Owner draws',                         'equity',    false, 810, NULL, NULL),
    ('eq_estimated_tax',   'Estimated tax payments',              'equity',    false, 820, NULL, NULL)
  ) AS t
$$;

INSERT INTO categories (business_id, template_key, name, type, on_pnl, sort_order,
                        tax_line_code, tax_line_label, tax_line_is_placeholder)
SELECT b.id, t.template_key, t.name, t.type, t.on_pnl, t.sort_order, NULL, NULL, true
  FROM businesses b CROSS JOIN app.default_category_template() t
 WHERE t.template_key = 'eq_estimated_tax'
ON CONFLICT DO NOTHING;
