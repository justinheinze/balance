-- 0025_app_onboarding
-- Onboarding answers for an app business: where customers buy, which stores
-- and reseller it sells through, and the commission rate the stores charge.
--
--   1. payment_channels gains 'app_store' (an app store sells on the
--      business's behalf and pays out monthly) and 'reseller' (a merchant of
--      record on the business's own site: it sells, collects the tax and pays
--      out what is left).
--   2. app_store_keys: the store adapters picked (several are allowed), or
--      'other' for a store whose reports are imported as files. reseller_key
--      and reseller_name work like card_processor_key and booking_platform_name.
--   3. store_commission_bps: the commission the stores take, in basis points
--      (1500 or 3000). Store reports give what customers paid and what the
--      business earned; the rate splits the difference into commission and
--      the tax the store kept. NULL = not sure yet.
-- No platform names appear here; adapter keys are data.

ALTER TABLE business_profiles DROP CONSTRAINT business_profiles_payment_channels_check;
ALTER TABLE business_profiles ADD CONSTRAINT business_profiles_payment_channels_check
  CHECK (payment_channels <@ ARRAY['card_processor', 'booking_platform', 'cash', 'check', 'transfer', 'app_store', 'reseller']);

ALTER TABLE business_profiles
  ADD COLUMN app_store_keys text[]
    CHECK (cardinality(app_store_keys) BETWEEN 1 AND 10
           AND array_to_string(app_store_keys, ',') ~ '^[a-z][a-z0-9_-]*(,[a-z][a-z0-9_-]*)*$'),
  ADD COLUMN reseller_key text CHECK (reseller_key ~ '^[a-z][a-z0-9_-]*$'),
  ADD COLUMN reseller_name text CHECK (length(reseller_name) BETWEEN 1 AND 60),
  ADD COLUMN store_commission_bps integer CHECK (store_commission_bps BETWEEN 0 AND 5000);
