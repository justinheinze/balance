-- 0029_tax_region
-- Where the customer was, on each sale line and sales tax line, when the
-- source says: a country code, with the state or province for countries that
-- tax by one ("US-TX", "CA-ON", "DE"). The sales tax report adds up sales,
-- taxable sales and tax collected by place, which is what a state return and
-- a registration threshold are measured in. The app records it; where the
-- business must register is for the preparer.
-- No platform names appear here.

ALTER TABLE payment_lines
  ADD COLUMN tax_region text CHECK (tax_region ~ '^[A-Z]{2}(-[A-Z0-9]{1,3})?$');

-- The effective view gains the place, at the end.
CREATE OR REPLACE VIEW effective_payment_lines WITH (security_invoker = true) AS
SELECT pl.id, pl.business_id, pl.payment_id, pl.line_key, pl.kind, pl.amount_minor,
       pl.quantity, pl.catalog_item_id,
       coalesce((app.override_value('payment_lines', pl.id, 'practitioner_party_id') #>> '{}')::uuid,
                pl.practitioner_party_id) AS practitioner_party_id,
       coalesce((app.override_value('payment_lines', pl.id, 'category_id') #>> '{}')::uuid,
                pl.category_id) AS category_id,
       p.occurred_at, p.status,
       pl.taxable, pl.sales_tax_rate_id,
       pl.gift_card_id,
       pl.tax_region
  FROM payment_lines pl
  JOIN payments p ON p.id = pl.payment_id
 WHERE pl.voided_at IS NULL AND p.voided_at IS NULL;
