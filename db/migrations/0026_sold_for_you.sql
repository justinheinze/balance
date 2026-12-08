-- 0026_sold_for_you
-- Marks money a store or reseller collected on the business's behalf.
--
-- An app store or a reseller (merchant of record) sells to the customer,
-- collects any sales tax, keeps its cut and pays out the rest later. Reports
-- treat that money differently from a sale the business made itself:
--
--   * on a cash basis it counts when the payout arrives, not on the day the
--     store recorded the sale;
--   * it never goes on the sales tax report, because the store, not the
--     business, collected and paid that tax;
--   * it shows in its own group on the payouts report, at the gross amount
--     before the store's cut (what a 1099-K from the store would show).
--
--   1. payments.sold_for_you and payouts.sold_for_you, set by the adapter on
--      each record it writes.
--   2. Backfill: a payment with a store_tax line, or with a fee in the
--      category the business uses for store commission, reseller fees or tax
--      the store kept, was sold for the business; so was a payout holding one.
-- No platform names appear here.

ALTER TABLE payments ADD COLUMN sold_for_you boolean NOT NULL DEFAULT false;
ALTER TABLE payouts  ADD COLUMN sold_for_you boolean NOT NULL DEFAULT false;

UPDATE payments p SET sold_for_you = true
 WHERE NOT p.sold_for_you
   AND (EXISTS (SELECT 1 FROM payment_lines l
                 WHERE l.payment_id = p.id AND l.kind::text = 'store_tax' AND l.voided_at IS NULL)
        OR EXISTS (SELECT 1 FROM fees f
                     JOIN category_defaults d ON d.business_id = f.business_id AND d.category_id = f.category_id
                    WHERE f.payment_id = p.id AND f.voided_at IS NULL
                      AND d.purpose IN ('fee:store_commission', 'fee:reseller', 'fee:store_tax')));

UPDATE payouts o SET sold_for_you = true
 WHERE NOT o.sold_for_you
   AND EXISTS (SELECT 1 FROM payout_items i JOIN payments p ON p.id = i.payment_id
                WHERE i.payout_id = o.id AND p.sold_for_you);
