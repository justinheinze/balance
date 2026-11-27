-- 0011_sales_tax
-- Phase 3, step 2: sales tax. Four changes:
--   1. Named sales tax rates per business (a business can collect at more
--      than one rate, e.g. a state rate and a combined local rate). The old
--      single prefill rate becomes the first named rate. Which rate applies
--      to what is a tax rule, so the owner names the rates and picks them;
--      the app never looks one up or applies one on its own.
--   2. Each sale line records whether it was taxable and at which rate, and
--      each sales tax line records which rate it collected. Null = not
--      recorded (older entries, or a source that doesn't say).
--   3. Filing frequency and the "taxable by default" choice, on the tax
--      settings. Both are tax rules, so either can be left for the preparer.
--   4. The effective payment lines view gains the two new columns.
-- Tax paid to the state is an ordinary expense in the "Sales tax collected"
-- liability category, so it needs no table of its own.
-- No platform names appear here.

-- ---------------------------------------------------------------------------
-- 1. Named rates
-- ---------------------------------------------------------------------------
CREATE TABLE sales_tax_rates (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id  uuid NOT NULL REFERENCES businesses(id),
  name         text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 60),
  -- Thousandths of a percent: 8.375% is 8375. Basis points can't hold the
  -- three-decimal rates many US localities use.
  rate_milli_pct integer NOT NULL CHECK (rate_milli_pct BETWEEN 0 AND 100000),
  sort_order   smallint NOT NULL DEFAULT 0,
  archived_at  timestamptz,
  created_by   uuid REFERENCES auth.users(id) DEFAULT app.current_user_id(),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, id)
);
-- Active names are unique so the payment form and the report never show two
-- rates that look the same.
CREATE UNIQUE INDEX sales_tax_rates_active_name
  ON sales_tax_rates (business_id, lower(btrim(name))) WHERE archived_at IS NULL;
CREATE TRIGGER touch BEFORE UPDATE ON sales_tax_rates FOR EACH ROW EXECUTE FUNCTION app.touch();

ALTER TABLE sales_tax_rates ENABLE ROW LEVEL SECURITY;
-- Everyone who enters payments needs to see the rates.
CREATE POLICY sales_tax_rates_select ON sales_tax_rates FOR SELECT USING (app.is_member(business_id));
CREATE POLICY sales_tax_rates_insert ON sales_tax_rates FOR INSERT WITH CHECK (app.is_owner(business_id));
CREATE POLICY sales_tax_rates_update ON sales_tax_rates FOR UPDATE
  USING (app.is_owner(business_id)) WITH CHECK (app.is_owner(business_id));
GRANT SELECT, INSERT ON sales_tax_rates TO ledger_app;
GRANT UPDATE (name, rate_milli_pct, sort_order, archived_at) ON sales_tax_rates TO ledger_app;
SELECT app.audit_table('sales_tax_rates');

-- The old single prefill rate becomes the first named rate. The column stays
-- for now so an older deploy keeps working; nothing new reads it.
INSERT INTO sales_tax_rates (business_id, name, rate_milli_pct, created_by)
SELECT business_id, 'Sales tax', sales_tax_prefill_rate_bps * 10, updated_by
  FROM business_tax_settings
 WHERE sales_tax_prefill_rate_bps IS NOT NULL;
COMMENT ON COLUMN business_tax_settings.sales_tax_prefill_rate_bps IS
  'Deprecated by sales_tax_rates (0011). Kept for older deploys; not read.';

-- ---------------------------------------------------------------------------
-- 2. Taxable flag and rate on payment lines
-- ---------------------------------------------------------------------------
ALTER TABLE payment_lines
  ADD COLUMN taxable boolean,
  ADD COLUMN sales_tax_rate_id uuid,
  ADD CONSTRAINT payment_lines_sales_tax_rate_fk
    FOREIGN KEY (business_id, sales_tax_rate_id) REFERENCES sales_tax_rates (business_id, id),
  -- Only sale lines (and the discounts against them) can be taxable.
  ADD CONSTRAINT payment_lines_taxable_kind
    CHECK (taxable IS NULL OR kind IN ('service', 'product', 'discount')),
  -- A rate means "taxed at" on a sale line and "collected at" on a tax line,
  -- and only makes sense on a line marked taxable.
  ADD CONSTRAINT payment_lines_rate_kind
    CHECK (sales_tax_rate_id IS NULL
           OR kind = 'sales_tax'
           OR (kind IN ('service', 'product', 'discount') AND taxable IS TRUE));

-- ---------------------------------------------------------------------------
-- 3. Filing frequency and the taxable default
-- ---------------------------------------------------------------------------
CREATE TYPE sales_tax_filing AS ENUM ('monthly', 'quarterly', 'yearly');
-- What the payment form ticks "Taxable" on by default. The owner can change
-- it on any line; it only saves typing.
CREATE TYPE sales_tax_taxable_default AS ENUM ('products', 'services', 'both', 'none');

ALTER TABLE business_tax_settings
  ADD COLUMN sales_tax_filing_frequency sales_tax_filing,       -- null = not set
  ADD COLUMN sales_tax_taxable_default  sales_tax_taxable_default; -- null = not set (nothing ticked)

ALTER TABLE business_tax_settings DROP CONSTRAINT business_tax_settings_ask_preparer_check;
ALTER TABLE business_tax_settings ADD CONSTRAINT business_tax_settings_ask_preparer_check
  CHECK (ask_preparer <@ ARRAY['entity_type', 'accounting_basis', 'tips_in_gross_receipts',
    'revenue_presentation', 'sales_tax_in_gross_receipts', 'apply_business_use_pct',
    'sales_tax_taxable_items', 'category_tax_lines', 'receipt_threshold',
    'sales_tax_filing_frequency']);

-- ---------------------------------------------------------------------------
-- 4. Effective view: same columns as before, two added at the end
-- ---------------------------------------------------------------------------
CREATE OR REPLACE VIEW effective_payment_lines WITH (security_invoker = true) AS
SELECT pl.id, pl.business_id, pl.payment_id, pl.line_key, pl.kind, pl.amount_minor,
       pl.quantity, pl.catalog_item_id,
       coalesce((app.override_value('payment_lines', pl.id, 'practitioner_party_id') #>> '{}')::uuid,
                pl.practitioner_party_id) AS practitioner_party_id,
       coalesce((app.override_value('payment_lines', pl.id, 'category_id') #>> '{}')::uuid,
                pl.category_id) AS category_id,
       p.occurred_at, p.status,
       pl.taxable, pl.sales_tax_rate_id
  FROM payment_lines pl
  JOIN payments p ON p.id = pl.payment_id
 WHERE pl.voided_at IS NULL AND p.voided_at IS NULL;
