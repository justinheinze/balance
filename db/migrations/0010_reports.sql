-- 0010_reports
-- Phase 3, step 1: the reports hub. Two changes:
--   1. A missing-receipt threshold on the tax settings. Which expenses need a
--      receipt depends on a tax rule, so the owner sets it (or picks "Ask my
--      preparer", which leaves it unset and puts it on the preparer list).
--      Unset means every expense without a receipt is listed.
--   2. Reported card totals: the gross amount a card processor or payment
--      platform reported for a calendar year (the 1099-K figure), typed in by
--      the owner or bookkeeper, so the payout reconciliation report can show
--      the difference against the ledger. One row per source per year;
--      corrections update it, and the audit log keeps the history.
-- No platform names appear here.

-- ---------------------------------------------------------------------------
-- 1. Missing-receipt threshold
-- ---------------------------------------------------------------------------
ALTER TABLE business_tax_settings
  ADD COLUMN missing_receipt_threshold_minor bigint CHECK (missing_receipt_threshold_minor >= 0);

ALTER TABLE business_tax_settings DROP CONSTRAINT business_tax_settings_ask_preparer_check;
ALTER TABLE business_tax_settings ADD CONSTRAINT business_tax_settings_ask_preparer_check
  CHECK (ask_preparer <@ ARRAY['entity_type', 'accounting_basis', 'tips_in_gross_receipts',
    'revenue_presentation', 'sales_tax_in_gross_receipts', 'apply_business_use_pct',
    'sales_tax_taxable_items', 'category_tax_lines', 'receipt_threshold']);

-- ---------------------------------------------------------------------------
-- 2. Reported card totals (the 1099-K figure), per source and calendar year
-- ---------------------------------------------------------------------------
CREATE TABLE reported_card_totals (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id    uuid NOT NULL REFERENCES businesses(id),
  calendar_year  smallint NOT NULL CHECK (calendar_year BETWEEN 2000 AND 2100),
  -- The connection whose payments this covers; null = payments entered by hand.
  connection_id  uuid,
  currency       char(3) NOT NULL,
  gross_minor    bigint NOT NULL CHECK (gross_minor >= 0),
  entered_by     uuid NOT NULL REFERENCES auth.users(id) DEFAULT app.current_user_id(),
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, id),
  FOREIGN KEY (business_id, connection_id) REFERENCES connections (business_id, id),
  FOREIGN KEY (business_id, currency) REFERENCES businesses (id, currency)
);
-- One figure per source per year. NULLS NOT DISTINCT makes "entered by hand"
-- (connection_id null) unique too.
CREATE UNIQUE INDEX reported_card_totals_one_per_year
  ON reported_card_totals (business_id, calendar_year, connection_id) NULLS NOT DISTINCT;
CREATE TRIGGER touch BEFORE UPDATE ON reported_card_totals FOR EACH ROW EXECUTE FUNCTION app.touch();

ALTER TABLE reported_card_totals ENABLE ROW LEVEL SECURITY;
CREATE POLICY reported_card_totals_select ON reported_card_totals FOR SELECT USING (app.can_read(business_id));
CREATE POLICY reported_card_totals_insert ON reported_card_totals FOR INSERT
  WITH CHECK (app.can_write(business_id) AND entered_by = app.current_user_id());
CREATE POLICY reported_card_totals_update ON reported_card_totals FOR UPDATE
  USING (app.can_write(business_id)) WITH CHECK (app.can_write(business_id));
GRANT SELECT, INSERT ON reported_card_totals TO ledger_app;
GRANT UPDATE (gross_minor, entered_by) ON reported_card_totals TO ledger_app;
SELECT app.audit_table('reported_card_totals');
