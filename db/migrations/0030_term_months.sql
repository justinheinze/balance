-- 0030_term_months
-- A sale line can say how many months it pays for (a yearly subscription is
-- 12), when the source says. On an accrual basis the profit and loss counts
-- such a line a month at a time, and what isn't counted yet is held as paid
-- ahead. Cash basis ignores it. Null = counted when sold, as before.
-- No platform names appear here.

ALTER TABLE payment_lines
  ADD COLUMN term_months smallint CHECK (term_months BETWEEN 2 AND 60);

-- The effective view gains the term, at the end.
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
       pl.tax_region,
       pl.term_months
  FROM payment_lines pl
  JOIN payments p ON p.id = pl.payment_id
 WHERE pl.voided_at IS NULL AND p.voided_at IS NULL;
