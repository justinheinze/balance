-- 0003_payments
-- Money coming in: payouts, payments (header + tenders + lines), refunds
-- (header + lines pointing at the lines they reverse) and fees.
--
-- Money is bigint minor units (cents) everywhere. Currency lives on headers
-- and is tied to the business's currency by a composite foreign key; lines
-- inherit it from their header.

-- Business-local calendar date of a timestamp, for "today" and monthly reports.
CREATE FUNCTION app.local_date(b uuid, ts timestamptz) RETURNS date
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT (ts AT TIME ZONE (SELECT time_zone FROM businesses WHERE id = b))::date
$$;

-- ---------------------------------------------------------------------------
-- Payouts: a processor's deposit to the bank. The gross/fees/refunds/net
-- figures are what the source reported; reconciliation (Phase 2) compares
-- them with the payments, refunds and fees linked through payout_items.
-- ---------------------------------------------------------------------------
CREATE TYPE payout_status AS ENUM ('pending', 'in_transit', 'paid', 'failed');

CREATE TABLE payouts (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id            uuid NOT NULL REFERENCES businesses(id),
  arrival_on             date NOT NULL,
  initiated_at           timestamptz,
  status                 payout_status NOT NULL DEFAULT 'paid',
  destination_account_id uuid,
  currency               char(3) NOT NULL,
  gross_minor            bigint NOT NULL,
  fees_minor             bigint NOT NULL DEFAULT 0 CHECK (fees_minor >= 0),
  refunds_minor          bigint NOT NULL DEFAULT 0 CHECK (refunds_minor >= 0),
  net_minor              bigint NOT NULL,
  source                 text NOT NULL,
  external_id            text NOT NULL,
  raw_event_id           uuid NOT NULL,
  created_by             uuid REFERENCES auth.users(id) DEFAULT app.current_user_id(),
  created_at             timestamptz NOT NULL DEFAULT now(),
  updated_at             timestamptz NOT NULL DEFAULT now(),
  voided_at              timestamptz,
  voided_by              uuid REFERENCES auth.users(id),
  void_reason            text,
  UNIQUE (business_id, id),
  UNIQUE (business_id, source, external_id),
  FOREIGN KEY (business_id, raw_event_id) REFERENCES raw_events (business_id, id),
  FOREIGN KEY (business_id, currency) REFERENCES businesses (id, currency),
  FOREIGN KEY (business_id, destination_account_id) REFERENCES accounts (business_id, id),
  CHECK (net_minor = gross_minor - fees_minor - refunds_minor)
);

-- ---------------------------------------------------------------------------
-- Payments: money received from a client.
-- ---------------------------------------------------------------------------
CREATE TYPE payment_status AS ENUM ('pending', 'completed', 'failed');

CREATE TABLE payments (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id   uuid NOT NULL REFERENCES businesses(id),
  occurred_at   timestamptz NOT NULL,
  party_id      uuid,
  status        payment_status NOT NULL DEFAULT 'completed',
  currency      char(3) NOT NULL,
  gross_minor   bigint NOT NULL CHECK (gross_minor >= 0),
  source        text NOT NULL,
  external_id   text NOT NULL,
  raw_event_id  uuid NOT NULL,
  created_by    uuid REFERENCES auth.users(id) DEFAULT app.current_user_id(),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  voided_at     timestamptz,
  voided_by     uuid REFERENCES auth.users(id),
  void_reason   text,
  UNIQUE (business_id, id),
  UNIQUE (business_id, source, external_id),
  FOREIGN KEY (business_id, raw_event_id) REFERENCES raw_events (business_id, id),
  FOREIGN KEY (business_id, currency) REFERENCES businesses (id, currency),
  FOREIGN KEY (business_id, party_id) REFERENCES parties (business_id, id)
);
CREATE INDEX payments_by_date ON payments (business_id, occurred_at);

-- How the client paid. Several rows = split tender (part gift card, part card).
-- A gift_card tender is what lowers the gift card liability.
CREATE TYPE tender_type AS ENUM ('card', 'cash', 'check', 'transfer', 'gift_card', 'other');

CREATE TABLE payment_tenders (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id   uuid NOT NULL,
  payment_id    uuid NOT NULL,
  tender_key    text NOT NULL,
  tender        tender_type NOT NULL,
  amount_minor  bigint NOT NULL CHECK (amount_minor > 0),
  -- For card tenders only: brand and last four, never the full number.
  card_brand    text CHECK (card_brand ~ '^[a-z_]{2,20}$'),
  card_last_four char(4) CHECK (card_last_four ~ '^[0-9]{4}$'),
  voided_at     timestamptz,
  UNIQUE (business_id, id),
  UNIQUE (payment_id, tender_key),
  FOREIGN KEY (business_id, payment_id) REFERENCES payments (business_id, id)
);

-- One part of a payment. Sign: discount lines are negative, all others are
-- zero or positive, so SUM(amount) over active lines = payment gross.
-- gift_card_redemption and package_redemption are reserved and rejected by
-- the shared validation schema: a gift card redemption is expressed by a
-- gift_card tender, and package redemption gets its own record in Phase 3.
CREATE TYPE payment_line_kind AS ENUM (
  'service', 'product', 'tip', 'sales_tax', 'discount',
  'gift_card_sale', 'gift_card_redemption', 'package_sale', 'package_redemption'
);

CREATE TABLE payment_lines (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id            uuid NOT NULL,
  payment_id             uuid NOT NULL,
  -- Stable key from the source (or line position for manual entries), so a
  -- re-normalized payment updates its lines instead of duplicating them.
  line_key               text NOT NULL,
  kind                   payment_line_kind NOT NULL,
  amount_minor           bigint NOT NULL,
  quantity               integer NOT NULL DEFAULT 1 CHECK (quantity > 0),
  catalog_item_id        uuid,
  practitioner_party_id  uuid,
  category_id            uuid,   -- null = uncategorized, shown for review
  voided_at              timestamptz,
  UNIQUE (business_id, id),
  UNIQUE (payment_id, line_key),
  FOREIGN KEY (business_id, payment_id) REFERENCES payments (business_id, id),
  FOREIGN KEY (business_id, catalog_item_id) REFERENCES catalog_items (business_id, id),
  FOREIGN KEY (business_id, practitioner_party_id) REFERENCES parties (business_id, id),
  FOREIGN KEY (business_id, category_id) REFERENCES categories (business_id, id),
  CHECK ((kind = 'discount') = (amount_minor < 0))
);
CREATE INDEX payment_lines_payment ON payment_lines (payment_id);

-- ---------------------------------------------------------------------------
-- Refunds: money returned, pointing at the specific lines reversed.
-- ---------------------------------------------------------------------------
CREATE TABLE refunds (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id   uuid NOT NULL REFERENCES businesses(id),
  payment_id    uuid NOT NULL,
  occurred_at   timestamptz NOT NULL,
  currency      char(3) NOT NULL,
  amount_minor  bigint NOT NULL CHECK (amount_minor > 0),
  tender        tender_type NOT NULL,
  source        text NOT NULL,
  external_id   text NOT NULL,
  raw_event_id  uuid NOT NULL,
  created_by    uuid REFERENCES auth.users(id) DEFAULT app.current_user_id(),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  voided_at     timestamptz,
  voided_by     uuid REFERENCES auth.users(id),
  void_reason   text,
  UNIQUE (business_id, id),
  UNIQUE (business_id, source, external_id),
  FOREIGN KEY (business_id, raw_event_id) REFERENCES raw_events (business_id, id),
  FOREIGN KEY (business_id, currency) REFERENCES businesses (id, currency),
  FOREIGN KEY (business_id, payment_id) REFERENCES payments (business_id, id)
);

CREATE TABLE refund_lines (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id      uuid NOT NULL,
  refund_id        uuid NOT NULL,
  payment_line_id  uuid NOT NULL,
  line_key         text NOT NULL,
  -- Positive amount reversed from the original line (for a discount line,
  -- the reversal of a negative amount is stored as negative).
  amount_minor     bigint NOT NULL CHECK (amount_minor <> 0),
  voided_at        timestamptz,
  UNIQUE (business_id, id),
  UNIQUE (refund_id, line_key),
  FOREIGN KEY (business_id, refund_id) REFERENCES refunds (business_id, id),
  FOREIGN KEY (business_id, payment_line_id) REFERENCES payment_lines (business_id, id)
);

-- ---------------------------------------------------------------------------
-- Fees: processor or platform charges, attached to a payment, a payout, or
-- neither (e.g. a monthly subscription fee).
-- ---------------------------------------------------------------------------
CREATE TABLE fees (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id   uuid NOT NULL REFERENCES businesses(id),
  occurred_at   timestamptz NOT NULL,
  payment_id    uuid,
  payout_id     uuid,
  currency      char(3) NOT NULL,
  amount_minor  bigint NOT NULL CHECK (amount_minor > 0),
  category_id   uuid,
  source        text NOT NULL,
  external_id   text NOT NULL,
  raw_event_id  uuid NOT NULL,
  created_by    uuid REFERENCES auth.users(id) DEFAULT app.current_user_id(),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  voided_at     timestamptz,
  voided_by     uuid REFERENCES auth.users(id),
  void_reason   text,
  UNIQUE (business_id, id),
  UNIQUE (business_id, source, external_id),
  FOREIGN KEY (business_id, raw_event_id) REFERENCES raw_events (business_id, id),
  FOREIGN KEY (business_id, currency) REFERENCES businesses (id, currency),
  FOREIGN KEY (business_id, payment_id) REFERENCES payments (business_id, id),
  FOREIGN KEY (business_id, payout_id) REFERENCES payouts (business_id, id),
  FOREIGN KEY (business_id, category_id) REFERENCES categories (business_id, id)
);

-- Which payments, refunds and fees a payout settled. Exactly one per row.
CREATE TABLE payout_items (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL,
  payout_id   uuid NOT NULL,
  payment_id  uuid,
  refund_id   uuid,
  fee_id      uuid,
  UNIQUE (business_id, id),
  FOREIGN KEY (business_id, payout_id)  REFERENCES payouts  (business_id, id),
  FOREIGN KEY (business_id, payment_id) REFERENCES payments (business_id, id),
  FOREIGN KEY (business_id, refund_id)  REFERENCES refunds  (business_id, id),
  FOREIGN KEY (business_id, fee_id)     REFERENCES fees     (business_id, id),
  CHECK (num_nonnulls(payment_id, refund_id, fee_id) = 1),
  UNIQUE (payment_id), UNIQUE (refund_id), UNIQUE (fee_id)
);

-- ---------------------------------------------------------------------------
-- Balance checks, run at COMMIT so a payment and its lines can be written in
-- any order inside one transaction:
--   active lines sum to gross; active tenders sum to gross (unless voided)
--   refund lines sum to the refund; no line is refunded beyond its amount
-- ---------------------------------------------------------------------------
CREATE FUNCTION app.check_payment_balances() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  pid uuid := coalesce(to_jsonb(NEW)->>'payment_id', NEW.id::text)::uuid;
  p   payments%ROWTYPE;
  line_total bigint; tender_total bigint;
BEGIN
  SELECT * INTO p FROM payments WHERE id = pid;
  IF p.voided_at IS NOT NULL OR p.status = 'failed' THEN RETURN NULL; END IF;
  SELECT coalesce(sum(amount_minor), 0) INTO line_total
    FROM payment_lines WHERE payment_id = pid AND voided_at IS NULL;
  SELECT coalesce(sum(amount_minor), 0) INTO tender_total
    FROM payment_tenders WHERE payment_id = pid AND voided_at IS NULL;
  IF line_total <> p.gross_minor THEN
    RAISE EXCEPTION 'Payment % lines total % but gross is %', pid, line_total, p.gross_minor;
  END IF;
  IF tender_total <> p.gross_minor THEN
    RAISE EXCEPTION 'Payment % tenders total % but gross is %', pid, tender_total, p.gross_minor;
  END IF;
  RETURN NULL;
END $$;

CREATE CONSTRAINT TRIGGER balanced AFTER INSERT OR UPDATE ON payments
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app.check_payment_balances();
CREATE CONSTRAINT TRIGGER balanced AFTER INSERT OR UPDATE ON payment_lines
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app.check_payment_balances();
CREATE CONSTRAINT TRIGGER balanced AFTER INSERT OR UPDATE ON payment_tenders
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app.check_payment_balances();

CREATE FUNCTION app.check_refund_balances() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  rid uuid := coalesce(to_jsonb(NEW)->>'refund_id', NEW.id::text)::uuid;
  r   refunds%ROWTYPE;
  total bigint;
  over record;
BEGIN
  SELECT * INTO r FROM refunds WHERE id = rid;
  IF r.voided_at IS NOT NULL THEN RETURN NULL; END IF;
  SELECT coalesce(sum(amount_minor), 0) INTO total
    FROM refund_lines WHERE refund_id = rid AND voided_at IS NULL;
  IF total <> r.amount_minor THEN
    RAISE EXCEPTION 'Refund % lines total % but amount is %', rid, total, r.amount_minor;
  END IF;
  -- Every reversed line must belong to the refunded payment, and the total
  -- refunded on a line across all active refunds cannot exceed the line.
  SELECT pl.id, pl.payment_id, pl.amount_minor, sum(rl.amount_minor) AS refunded INTO over
    FROM refund_lines rl
    JOIN refunds rf ON rf.id = rl.refund_id AND rf.voided_at IS NULL
    JOIN payment_lines pl ON pl.id = rl.payment_line_id
   WHERE rl.voided_at IS NULL
     AND rl.payment_line_id IN (SELECT payment_line_id FROM refund_lines WHERE refund_id = rid)
   GROUP BY pl.id
  HAVING pl.payment_id <> r.payment_id
      OR abs(sum(rl.amount_minor)) > abs(pl.amount_minor)
      OR sign(sum(rl.amount_minor)) <> sign(pl.amount_minor)
   LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'Refund % reverses line % beyond its amount or from another payment', rid, over.id;
  END IF;
  RETURN NULL;
END $$;

CREATE CONSTRAINT TRIGGER balanced AFTER INSERT OR UPDATE ON refunds
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app.check_refund_balances();
CREATE CONSTRAINT TRIGGER balanced AFTER INSERT OR UPDATE ON refund_lines
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app.check_refund_balances();

CREATE TRIGGER touch BEFORE UPDATE ON payouts  FOR EACH ROW EXECUTE FUNCTION app.touch();
CREATE TRIGGER touch BEFORE UPDATE ON payments FOR EACH ROW EXECUTE FUNCTION app.touch();
CREATE TRIGGER touch BEFORE UPDATE ON refunds  FOR EACH ROW EXECUTE FUNCTION app.touch();
CREATE TRIGGER touch BEFORE UPDATE ON fees     FOR EACH ROW EXECUTE FUNCTION app.touch();

-- ---------------------------------------------------------------------------
-- RLS
--   Readers (owner, bookkeeper, accountant) see everything.
--   Staff may add payments and see only the ones they entered today, in the
--   business's time zone. Staff cannot edit, void or refund.
--   Payouts, refunds, fees and payout items: owner/bookkeeper write.
-- ---------------------------------------------------------------------------
CREATE FUNCTION app.staff_owns_payment(b uuid, pid uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT app.can_enter(b) AND EXISTS (
    SELECT 1 FROM payments p
     WHERE p.id = pid AND p.business_id = b
       AND p.created_by = app.current_user_id()
       AND app.local_date(b, p.created_at) = app.local_date(b, now()))
$$;

ALTER TABLE payouts         ENABLE ROW LEVEL SECURITY;
ALTER TABLE payments        ENABLE ROW LEVEL SECURITY;
ALTER TABLE payment_tenders ENABLE ROW LEVEL SECURITY;
ALTER TABLE payment_lines   ENABLE ROW LEVEL SECURITY;
ALTER TABLE refunds         ENABLE ROW LEVEL SECURITY;
ALTER TABLE refund_lines    ENABLE ROW LEVEL SECURITY;
ALTER TABLE fees            ENABLE ROW LEVEL SECURITY;
ALTER TABLE payout_items    ENABLE ROW LEVEL SECURITY;

CREATE POLICY payments_select ON payments FOR SELECT
  USING (app.can_read(business_id) OR app.staff_owns_payment(business_id, id));
CREATE POLICY payments_insert ON payments FOR INSERT
  WITH CHECK (app.can_enter(business_id) AND created_by IS NOT DISTINCT FROM app.current_user_id());
CREATE POLICY payments_update ON payments FOR UPDATE USING (app.can_write(business_id));

CREATE POLICY tenders_select ON payment_tenders FOR SELECT
  USING (app.can_read(business_id) OR app.staff_owns_payment(business_id, payment_id));
CREATE POLICY tenders_insert ON payment_tenders FOR INSERT
  WITH CHECK (app.can_write(business_id) OR app.staff_owns_payment(business_id, payment_id));
CREATE POLICY tenders_update ON payment_tenders FOR UPDATE USING (app.can_write(business_id));

CREATE POLICY lines_select ON payment_lines FOR SELECT
  USING (app.can_read(business_id) OR app.staff_owns_payment(business_id, payment_id));
CREATE POLICY lines_insert ON payment_lines FOR INSERT
  WITH CHECK (app.can_write(business_id) OR app.staff_owns_payment(business_id, payment_id));
CREATE POLICY lines_update ON payment_lines FOR UPDATE USING (app.can_write(business_id));

CREATE POLICY payouts_select ON payouts FOR SELECT USING (app.can_read(business_id));
CREATE POLICY payouts_insert ON payouts FOR INSERT WITH CHECK (app.can_write(business_id));
CREATE POLICY payouts_update ON payouts FOR UPDATE USING (app.can_write(business_id));

CREATE POLICY refunds_select ON refunds FOR SELECT USING (app.can_read(business_id));
CREATE POLICY refunds_insert ON refunds FOR INSERT WITH CHECK (app.can_write(business_id));
CREATE POLICY refunds_update ON refunds FOR UPDATE USING (app.can_write(business_id));

CREATE POLICY refund_lines_select ON refund_lines FOR SELECT USING (app.can_read(business_id));
CREATE POLICY refund_lines_insert ON refund_lines FOR INSERT WITH CHECK (app.can_write(business_id));
CREATE POLICY refund_lines_update ON refund_lines FOR UPDATE USING (app.can_write(business_id));

CREATE POLICY fees_select ON fees FOR SELECT USING (app.can_read(business_id));
CREATE POLICY fees_insert ON fees FOR INSERT WITH CHECK (app.can_write(business_id));
CREATE POLICY fees_update ON fees FOR UPDATE USING (app.can_write(business_id));

CREATE POLICY payout_items_select ON payout_items FOR SELECT USING (app.can_read(business_id));
CREATE POLICY payout_items_insert ON payout_items FOR INSERT WITH CHECK (app.can_write(business_id));

GRANT SELECT, INSERT, UPDATE ON payouts, payments, payment_tenders, payment_lines,
  refunds, refund_lines, fees TO ledger_app;
GRANT SELECT, INSERT ON payout_items TO ledger_app;

SELECT app.audit_table('payouts');
SELECT app.audit_table('payments');
SELECT app.audit_table('payment_tenders');
SELECT app.audit_table('payment_lines');
SELECT app.audit_table('refunds');
SELECT app.audit_table('refund_lines');
SELECT app.audit_table('fees');
SELECT app.audit_table('payout_items');
