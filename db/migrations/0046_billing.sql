-- 0046_billing
-- Paying for a hosted copy, and fair-use counts.
--
-- Nothing here does anything unless whoever hosts the app turns billing on
-- in its environment. A copy you host yourself never makes a row in
-- business_billing, so it is never read-only and never limited.
--
--   1. business_billing: one row per business, holding when its free trial
--      ends and what the payment processor last said about its subscription.
--   2. app.billing_gate: called as each request's transaction opens. When
--      the trial has ended and nothing is paid, it turns that transaction
--      read-only, so nothing in the app (a screen, the daily sync, a
--      connected assistant) can save to the business. Reading and exporting
--      still work.
--   3. usage_counts: how many times a business used something that costs the
--      host money this month, with a function that counts and refuses past a
--      limit in one step.
-- No platform names appear here.

-- ---------------------------------------------------------------------------
-- 1. Where each business stands
-- ---------------------------------------------------------------------------
CREATE TABLE business_billing (
  business_id                uuid PRIMARY KEY REFERENCES businesses(id) ON DELETE CASCADE,
  trial_started_at           timestamptz NOT NULL DEFAULT now(),
  trial_ends_at              timestamptz NOT NULL,
  -- Free for good. Set by whoever hosts the app, for their own books or a friend's.
  complimentary              boolean NOT NULL DEFAULT false,
  processor_customer_id      text UNIQUE CHECK (length(processor_customer_id) BETWEEN 1 AND 255),
  processor_subscription_id  text UNIQUE CHECK (length(processor_subscription_id) BETWEEN 1 AND 255),
  -- The processor's word for the subscription, as it last reported it.
  status                     text CHECK (status IN
                               ('trialing', 'active', 'past_due', 'unpaid', 'canceled', 'incomplete', 'incomplete_expired', 'paused')),
  current_period_end         timestamptz,
  cancel_at_period_end       boolean NOT NULL DEFAULT false,
  updated_at                 timestamptz NOT NULL DEFAULT now()
);
-- No policy and no grant: the app reads and writes only through the functions below.
ALTER TABLE business_billing ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint

-- The one rule for "read-only": not free for good, the trial is over, and the
-- subscription isn't one that is paid or still being collected. A payment
-- that failed keeps the business open while the processor retries it
-- (past_due); when the processor gives up, it reports unpaid or canceled.
CREATE FUNCTION app.billing_rule(complimentary boolean, status text, trial_ends_at timestamptz) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT NOT complimentary
     AND coalesce(status, '') NOT IN ('trialing', 'active', 'past_due')
     AND trial_ends_at <= now()
$$;
--> statement-breakpoint

-- Whether a business is read-only right now. False for a business with no row.
CREATE FUNCTION app.billing_locked(b uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT coalesce((SELECT app.billing_rule(complimentary, status, trial_ends_at) FROM business_billing WHERE business_id = b), false)
$$;
REVOKE ALL ON FUNCTION app.billing_locked(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.billing_locked(uuid) TO ledger_app;
--> statement-breakpoint

-- Called as a transaction opens, when billing is on. Read-only businesses
-- get a read-only transaction: the database then refuses every statement
-- that would change anything, whatever asked for it. A business seen for the
-- first time starts its free trial here.
CREATE FUNCTION app.billing_gate(b uuid, trial_days integer) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  r record;
BEGIN
  SELECT complimentary, status, trial_ends_at INTO r FROM business_billing WHERE business_id = b;
  IF NOT FOUND THEN
    IF NOT current_setting('transaction_read_only')::boolean THEN
      INSERT INTO business_billing (business_id, trial_ends_at)
      SELECT id, now() + make_interval(days => greatest(trial_days, 0)) FROM businesses WHERE id = b
      ON CONFLICT DO NOTHING;
    END IF;
    RETURN false;
  END IF;
  IF app.billing_rule(r.complimentary, r.status, r.trial_ends_at) THEN
    PERFORM set_config('transaction_read_only', 'on', true);
    RETURN true;
  END IF;
  RETURN false;
END $$;
REVOKE ALL ON FUNCTION app.billing_gate(uuid, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.billing_gate(uuid, integer) TO ledger_app;
--> statement-breakpoint

-- Where a business stands, for the screens: starts the trial if this is the
-- first anyone has asked. No customer or subscription numbers are returned.
CREATE FUNCTION app.billing_state(b uuid, trial_days integer)
RETURNS TABLE (trial_ends_at timestamptz, complimentary boolean, status text, current_period_end timestamptz,
               cancel_at_period_end boolean, subscribed boolean, locked boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  INSERT INTO business_billing (business_id, trial_ends_at)
  SELECT id, now() + make_interval(days => greatest(trial_days, 0)) FROM businesses WHERE id = b
  ON CONFLICT DO NOTHING;
  RETURN QUERY
    SELECT x.trial_ends_at, x.complimentary, x.status, x.current_period_end, x.cancel_at_period_end,
           x.processor_subscription_id IS NOT NULL AND coalesce(x.status, '') NOT IN ('canceled', 'incomplete_expired'),
           app.billing_rule(x.complimentary, x.status, x.trial_ends_at)
      FROM business_billing x WHERE x.business_id = b;
END $$;
REVOKE ALL ON FUNCTION app.billing_state(uuid, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.billing_state(uuid, integer) TO ledger_app;
--> statement-breakpoint

-- The processor's customer and subscription numbers, for an owner opening
-- checkout or the billing portal. Owners of the selected business only.
CREATE FUNCTION app.billing_account(b uuid)
RETURNS TABLE (customer_id text, subscription_id text, status text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT app.is_owner(b) THEN
    RAISE EXCEPTION 'Only an owner can manage billing' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN QUERY SELECT x.processor_customer_id, x.processor_subscription_id, x.status FROM business_billing x WHERE x.business_id = b;
END $$;
REVOKE ALL ON FUNCTION app.billing_account(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.billing_account(uuid) TO ledger_app;
--> statement-breakpoint

-- Records what the processor said. The app calls this only after checking
-- the processor's signature, or after asking the processor itself. A null
-- leaves that fact as it was.
--
-- A late word about an old subscription never replaces a live one: when the
-- business already has a different subscription that is paid or being
-- collected, news of another that isn't is ignored.
CREATE FUNCTION app.billing_record(
  b uuid, customer text, subscription text, new_status text, period_end timestamptz, cancels boolean, trial_days integer
) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  r business_billing;
BEGIN
  INSERT INTO business_billing (business_id, trial_ends_at)
  SELECT id, now() + make_interval(days => greatest(trial_days, 0)) FROM businesses WHERE id = b
  ON CONFLICT DO NOTHING;
  SELECT * INTO r FROM business_billing WHERE business_id = b FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  IF subscription IS NOT NULL AND r.processor_subscription_id IS NOT NULL AND r.processor_subscription_id <> subscription
     AND coalesce(r.status, '') IN ('trialing', 'active', 'past_due')
     AND coalesce(new_status, '') NOT IN ('trialing', 'active', 'past_due') THEN
    RETURN false;
  END IF;
  UPDATE business_billing SET
    processor_customer_id = coalesce(customer, processor_customer_id),
    processor_subscription_id = coalesce(subscription, processor_subscription_id),
    status = CASE WHEN subscription IS NULL THEN status ELSE new_status END,
    current_period_end = CASE WHEN subscription IS NULL THEN current_period_end ELSE period_end END,
    cancel_at_period_end = CASE WHEN subscription IS NULL THEN cancel_at_period_end ELSE coalesce(cancels, false) END,
    updated_at = now()
  WHERE business_id = b;
  RETURN true;
END $$;
REVOKE ALL ON FUNCTION app.billing_record(uuid, text, text, text, timestamptz, boolean, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.billing_record(uuid, text, text, text, timestamptz, boolean, integer) TO ledger_app;
--> statement-breakpoint

-- Which business a customer or subscription number belongs to, for news from
-- the processor that doesn't carry the business itself.
CREATE FUNCTION app.billing_find(customer text, subscription text) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT business_id FROM business_billing
   WHERE (subscription IS NOT NULL AND processor_subscription_id = subscription)
      OR (customer IS NOT NULL AND processor_customer_id = customer)
   ORDER BY (processor_subscription_id = subscription) DESC NULLS LAST
   LIMIT 1
$$;
REVOKE ALL ON FUNCTION app.billing_find(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.billing_find(text, text) TO ledger_app;
--> statement-breakpoint

-- Subscriptions whose paid time ran out hours ago and that still read as
-- open: the processor should have said what happened by now. The daily job
-- asks it about each, in case a message never arrived.
CREATE FUNCTION app.billing_overdue() RETURNS TABLE (business_id uuid, subscription_id text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT x.business_id, x.processor_subscription_id FROM business_billing x
   WHERE x.processor_subscription_id IS NOT NULL
     AND x.status IN ('trialing', 'active', 'past_due')
     AND x.current_period_end < now() - interval '6 hours'
   ORDER BY x.current_period_end
   LIMIT 200
$$;
REVOKE ALL ON FUNCTION app.billing_overdue() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.billing_overdue() TO ledger_app;
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- 2. Fair-use counts
-- ---------------------------------------------------------------------------
CREATE TABLE usage_counts (
  business_id  uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  kind         text NOT NULL CHECK (kind ~ '^[a-z][a-z_]{0,39}$'),
  -- The first day of the month counted, in UTC.
  month        date NOT NULL CHECK (extract(day FROM month) = 1),
  used         integer NOT NULL DEFAULT 0 CHECK (used >= 0),
  PRIMARY KEY (business_id, kind, month)
);
-- No policy and no grant: counted and read through the functions below.
ALTER TABLE usage_counts ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint

-- Counts one use, unless the month's limit is already reached; says whether
-- it was counted. No limit when cap is null. Two requests at the same moment
-- can't both take the last one.
CREATE FUNCTION app.usage_take(b uuid, k text, cap integer) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  taken boolean;
BEGIN
  IF cap IS NOT NULL AND cap <= 0 THEN RETURN false; END IF;
  INSERT INTO usage_counts (business_id, kind, month, used)
  VALUES (b, k, date_trunc('month', now() AT TIME ZONE 'UTC')::date, 1)
  ON CONFLICT (business_id, kind, month) DO UPDATE SET used = usage_counts.used + 1
    WHERE cap IS NULL OR usage_counts.used < cap
  RETURNING true INTO taken;
  RETURN coalesce(taken, false);
END $$;
REVOKE ALL ON FUNCTION app.usage_take(uuid, text, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.usage_take(uuid, text, integer) TO ledger_app;
--> statement-breakpoint

-- The two sizes the app checks before it stores a file or connects a source.
-- Receipts: those attached to an expense, and those that arrived by email and
-- are still waiting. Sources: the ones that hold a sign-in, which are the
-- feeds the host is billed for; files brought in by hand don't count.
CREATE FUNCTION app.usage_sizes(b uuid) RETURNS TABLE (storage_bytes bigint, connections bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT (SELECT coalesce(sum(byte_size), 0)::bigint FROM receipts WHERE business_id = b AND voided_at IS NULL)
       + (SELECT coalesce(sum(byte_size), 0)::bigint FROM emailed_receipts WHERE business_id = b AND filed_at IS NULL AND dismissed_at IS NULL),
         (SELECT count(*)::bigint FROM connections WHERE business_id = b AND credentials_ref IS NOT NULL AND status IN ('active', 'needs_reauth'))
$$;
REVOKE ALL ON FUNCTION app.usage_sizes(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.usage_sizes(uuid) TO ledger_app;
--> statement-breakpoint

-- What a business has used: this month's counts, the size of the receipts it
-- keeps, and how many sources it has connected. Members of the selected
-- business only.
CREATE FUNCTION app.usage_now(b uuid) RETURNS TABLE (kind text, used bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT app.is_member(b) THEN RETURN; END IF;
  RETURN QUERY
    SELECT u.kind, u.used::bigint FROM usage_counts u
     WHERE u.business_id = b AND u.month = date_trunc('month', now() AT TIME ZONE 'UTC')::date
    UNION ALL
    SELECT 'storage_bytes', s.storage_bytes FROM app.usage_sizes(b) s
    UNION ALL
    SELECT 'connections', s.connections FROM app.usage_sizes(b) s;
END $$;
REVOKE ALL ON FUNCTION app.usage_now(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.usage_now(uuid) TO ledger_app;
