-- 0019_demo
-- Sample businesses for showing Balance before anyone uses it for real.
--
--   1. demo_businesses marks a business as a sample. Only a brand-new business,
--      in the same transaction that onboarding created it, can be marked, so a
--      real business can never become a sample or be filled with made-up data.
--      The app also only offers it while DEMO_MODE is on.
--   2. app.purge_demo_business deletes a sample business and everything in it,
--      so the owner can run onboarding again. Financial records are never
--      deleted otherwise: the no-delete guards now let a row go only while this
--      function is purging that row's own sample business.
-- No platform names appear here.

-- ---------------------------------------------------------------------------
-- 1. Which businesses are samples
-- ---------------------------------------------------------------------------
CREATE TABLE demo_businesses (
  -- Deleting the business (only app.purge_demo_business can) removes the mark.
  business_id  uuid PRIMARY KEY REFERENCES businesses(id) ON DELETE CASCADE,
  created_at   timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE demo_businesses ENABLE ROW LEVEL SECURITY;
CREATE POLICY demo_businesses_select ON demo_businesses FOR SELECT USING (app.is_member(business_id));
-- No INSERT, UPDATE or DELETE for the app: marking goes through the function below.
GRANT SELECT ON demo_businesses TO ledger_app;

-- Marks the business selected for this transaction as a sample. Refused
-- unless the caller owns it and it is brand new: created in this transaction
-- (or the last ten minutes) with nothing imported or entered yet.
CREATE FUNCTION app.mark_demo_business(b uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT app.is_owner(b) THEN
    RAISE EXCEPTION 'Only an owner can make a sample business' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM businesses WHERE id = b AND created_at > now() - interval '10 minutes')
     OR EXISTS (SELECT 1 FROM raw_events WHERE business_id = b) THEN
    RAISE EXCEPTION 'Only a brand-new business can hold sample data' USING ERRCODE = 'check_violation';
  END IF;
  INSERT INTO demo_businesses (business_id) VALUES (b) ON CONFLICT DO NOTHING;
END $$;
REVOKE ALL ON FUNCTION app.mark_demo_business(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.mark_demo_business(uuid) TO ledger_app;

-- ---------------------------------------------------------------------------
-- 2. Deleting a sample business
-- ---------------------------------------------------------------------------
-- The no-delete guards allow a delete only when app.purging_business names
-- the row's own business. Only app.purge_demo_business sets it, and the app
-- role has no DELETE grant on any guarded table, so setting it by hand does
-- nothing.
CREATE OR REPLACE FUNCTION app.audit() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF nullif(current_setting('app.purging_business', true), '') = coalesce(to_jsonb(OLD)->>'business_id', to_jsonb(OLD)->>'id') THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'Financial records are voided, not deleted (%).', TG_TABLE_NAME;
  END IF;
  -- Most tables have id + business_id; businesses itself has only id, and
  -- business_tax_settings only business_id.
  INSERT INTO audit_log (business_id, actor_user_id, action, table_name, record_id, before, after, via)
  VALUES (coalesce(to_jsonb(NEW)->>'business_id', to_jsonb(NEW)->>'id')::uuid,
          app.current_user_id(), lower(TG_OP), TG_TABLE_NAME,
          coalesce(to_jsonb(NEW)->>'id', to_jsonb(NEW)->>'business_id')::uuid,
          CASE WHEN TG_OP = 'UPDATE' THEN to_jsonb(OLD) END, to_jsonb(NEW),
          left(nullif(current_setting('app.via', true), ''), 120));
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION app.raw_events_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF nullif(current_setting('app.purging_business', true), '') = OLD.business_id::text THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'raw_events is append-only';
  END IF;
  IF (to_jsonb(NEW) - 'normalized_at' - 'normalize_error') IS DISTINCT FROM
     (to_jsonb(OLD) - 'normalized_at' - 'normalize_error') THEN
    RAISE EXCEPTION 'raw_events is append-only; only normalized_at and normalize_error may change';
  END IF;
  RETURN NEW;
END $$;

-- Deletes a sample business and every row that belongs to it, in whatever
-- order the foreign keys allow, so tables added later are covered too.
-- Owners only, and only for a business marked as a sample.
CREATE FUNCTION app.purge_demo_business(b uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  pending regclass[];
  blocked regclass[];
  t regclass;
  passes int := 0;
BEGIN
  IF NOT app.is_owner(b) THEN
    RAISE EXCEPTION 'Only an owner can delete a sample business' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM demo_businesses WHERE business_id = b) THEN
    RAISE EXCEPTION 'Only a sample business can be deleted' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM set_config('app.purging_business', b::text, true);

  SELECT array_agg(c.oid::regclass) INTO pending
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'business_id' AND NOT a.attisdropped
   WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') AND c.relname <> 'demo_businesses';

  LOOP
    blocked := '{}';
    FOREACH t IN ARRAY pending LOOP
      BEGIN
        EXECUTE format('DELETE FROM %s WHERE business_id = $1', t) USING b;
      EXCEPTION WHEN foreign_key_violation THEN
        -- Another table still points at these rows; try again next pass.
        blocked := blocked || t;
      END;
    END LOOP;
    EXIT WHEN cardinality(blocked) = 0;
    passes := passes + 1;
    IF passes > 40 OR cardinality(blocked) = cardinality(pending) THEN
      RAISE EXCEPTION 'Could not delete the sample business: % still referenced', blocked;
    END IF;
    pending := blocked;
  END LOOP;

  DELETE FROM businesses WHERE id = b;
  PERFORM set_config('app.purging_business', '', true);
END $$;
REVOKE ALL ON FUNCTION app.purge_demo_business(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.purge_demo_business(uuid) TO ledger_app;

-- ---------------------------------------------------------------------------
-- 3. Indexes a year of books needs
-- A sample business holds about a year of activity, which showed that the
-- inbox, Deposits and reconciliation look up these links row by row with no
-- index: the inbox took over 30 seconds. Real businesses reach the same size.
-- ---------------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS payout_items_payout ON payout_items (payout_id);
CREATE INDEX IF NOT EXISTS bank_transactions_matched_payout ON bank_transactions (matched_payout_id) WHERE matched_payout_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS bank_transactions_matched_expense ON bank_transactions (matched_expense_id) WHERE matched_expense_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS fees_payout ON fees (payout_id) WHERE payout_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS fees_payment ON fees (payment_id) WHERE payment_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS refunds_payment ON refunds (payment_id);
CREATE INDEX IF NOT EXISTS refund_lines_payment_line ON refund_lines (payment_line_id);
CREATE INDEX IF NOT EXISTS payment_tenders_gift_card ON payment_tenders (gift_card_id) WHERE gift_card_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS payment_lines_gift_card ON payment_lines (gift_card_id) WHERE gift_card_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS payment_lines_practitioner ON payment_lines (practitioner_party_id) WHERE practitioner_party_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS expenses_vendor ON expenses (vendor_party_id) WHERE vendor_party_id IS NOT NULL;

-- Filling a sample business adds a year of rows in one go, before the
-- planner has statistics for them, and the first inbox load then picks a
-- plan that takes many seconds. This refreshes them right after the fill.
-- Only for the sample business selected in this transaction.
CREATE FUNCTION app.refresh_demo_statistics() RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM demo_businesses WHERE business_id = app.current_business_id()) OR NOT app.is_owner(app.current_business_id()) THEN
    RETURN;
  END IF;
  ANALYZE raw_events, external_refs, parties, gift_cards, payouts, payments, payment_lines, payment_tenders,
    client_packages, package_redemptions, refunds, refund_lines, fees, payout_items, expenses, expense_lines,
    receipts, bank_transactions, review_dismissals, overrides;
END $$;
REVOKE ALL ON FUNCTION app.refresh_demo_statistics() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.refresh_demo_statistics() TO ledger_app;
