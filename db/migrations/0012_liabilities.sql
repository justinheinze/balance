-- 0012_liabilities
-- Phase 3, step 3: gift cards, packages and memberships as money owed to
-- clients until it's used. Five changes:
--   1. Gift cards, optionally tracked card by card with a short reference
--      the business chooses (never a full card number). A gift card sale
--      line and a gift card tender can point at the card.
--   2. Client packages: sessions or credits a client bought, created from the
--      package sale line. Memberships are packages with kind 'membership'.
--   3. Package redemptions: using a session moves its share of the price from
--      owed to earned. This is the separate redemption record the reserved
--      package_redemption line kind was held for.
--   4. Balance adjustments: an owner or bookkeeper corrects a balance or
--      records one that expired. When unused balances may be written off is
--      a tax and state-law question, so the app never does it on its own.
--   5. How the business tracks gift cards (total only, or card by card), and
--      two new questions for the preparer.
-- No platform names appear here.

-- ---------------------------------------------------------------------------
-- 1. Gift cards
-- ---------------------------------------------------------------------------
CREATE TABLE gift_cards (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id   uuid NOT NULL REFERENCES businesses(id),
  -- What staff write on the card or the source shows, e.g. "GC-0142" or the
  -- last four digits. Never a full card number.
  reference     text NOT NULL CHECK (char_length(btrim(reference)) BETWEEN 1 AND 30 AND regexp_replace(reference, '[\s.-]', '', 'g') !~ '\d{8,}'),
  party_id      uuid,   -- who bought it, optional
  source        text NOT NULL,
  external_id   text NOT NULL,
  raw_event_id  uuid NOT NULL,
  created_by    uuid REFERENCES auth.users(id) DEFAULT app.current_user_id(),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  voided_at     timestamptz,
  UNIQUE (business_id, id),
  UNIQUE (business_id, source, external_id),
  FOREIGN KEY (business_id, raw_event_id) REFERENCES raw_events (business_id, id),
  FOREIGN KEY (business_id, party_id) REFERENCES parties (business_id, id)
);
CREATE INDEX gift_cards_reference ON gift_cards (business_id, lower(reference));
CREATE TRIGGER touch BEFORE UPDATE ON gift_cards FOR EACH ROW EXECUTE FUNCTION app.touch();

ALTER TABLE payment_lines ADD COLUMN gift_card_id uuid,
  ADD CONSTRAINT payment_lines_gift_card_fk FOREIGN KEY (business_id, gift_card_id) REFERENCES gift_cards (business_id, id),
  ADD CONSTRAINT payment_lines_gift_card_kind CHECK (gift_card_id IS NULL OR kind = 'gift_card_sale');
ALTER TABLE payment_tenders ADD COLUMN gift_card_id uuid,
  ADD CONSTRAINT payment_tenders_gift_card_fk FOREIGN KEY (business_id, gift_card_id) REFERENCES gift_cards (business_id, id),
  ADD CONSTRAINT payment_tenders_gift_card_tender CHECK (gift_card_id IS NULL OR tender = 'gift_card');

-- ---------------------------------------------------------------------------
-- 2. Client packages and memberships
-- ---------------------------------------------------------------------------
CREATE TYPE package_kind AS ENUM ('package', 'membership');

CREATE TABLE client_packages (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id      uuid NOT NULL REFERENCES businesses(id),
  kind             package_kind NOT NULL DEFAULT 'package',
  name             text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 80),
  party_id         uuid,
  -- The sale line it came from; one package per line.
  payment_line_id  uuid NOT NULL,
  sessions_total   integer NOT NULL CHECK (sessions_total BETWEEN 1 AND 1000),
  price_minor      bigint NOT NULL CHECK (price_minor >= 0),
  currency         char(3) NOT NULL,
  sold_at          timestamptz NOT NULL,
  -- Informational; nothing expires automatically.
  expires_on       date,
  created_by       uuid REFERENCES auth.users(id) DEFAULT app.current_user_id(),
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  voided_at        timestamptz,
  UNIQUE (business_id, id),
  UNIQUE (payment_line_id),
  FOREIGN KEY (business_id, payment_line_id) REFERENCES payment_lines (business_id, id),
  FOREIGN KEY (business_id, party_id) REFERENCES parties (business_id, id),
  FOREIGN KEY (business_id, currency) REFERENCES businesses (id, currency)
);
CREATE INDEX client_packages_party ON client_packages (business_id, party_id);
CREATE TRIGGER touch BEFORE UPDATE ON client_packages FOR EACH ROW EXECUTE FUNCTION app.touch();

-- ---------------------------------------------------------------------------
-- 3. Package redemptions
-- ---------------------------------------------------------------------------
CREATE TABLE package_redemptions (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id            uuid NOT NULL REFERENCES businesses(id),
  client_package_id      uuid NOT NULL,
  occurred_at            timestamptz NOT NULL,
  sessions               integer NOT NULL DEFAULT 1 CHECK (sessions BETWEEN 1 AND 100),
  -- The share of the price this use earns, worked out when it's recorded so
  -- later corrections to the package don't rewrite past months.
  value_minor            bigint NOT NULL CHECK (value_minor >= 0),
  practitioner_party_id  uuid,
  category_id            uuid,   -- income category; null = the business default
  created_by             uuid REFERENCES auth.users(id) DEFAULT app.current_user_id(),
  created_at             timestamptz NOT NULL DEFAULT now(),
  voided_at              timestamptz,
  voided_by              uuid REFERENCES auth.users(id),
  void_reason            text,
  UNIQUE (business_id, id),
  FOREIGN KEY (business_id, client_package_id) REFERENCES client_packages (business_id, id),
  FOREIGN KEY (business_id, practitioner_party_id) REFERENCES parties (business_id, id),
  FOREIGN KEY (business_id, category_id) REFERENCES categories (business_id, id)
);
CREATE INDEX package_redemptions_package ON package_redemptions (client_package_id);

-- Never use more sessions than the package holds.
CREATE FUNCTION app.check_package_sessions() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  total int;
  used int;
BEGIN
  SELECT sessions_total INTO total FROM client_packages WHERE id = NEW.client_package_id FOR UPDATE;
  SELECT coalesce(sum(sessions), 0) INTO used FROM package_redemptions
   WHERE client_package_id = NEW.client_package_id AND voided_at IS NULL;
  IF used > total THEN
    RAISE EXCEPTION 'This package has no sessions left' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER sessions_left AFTER INSERT OR UPDATE ON package_redemptions
  DEFERRABLE INITIALLY IMMEDIATE FOR EACH ROW EXECUTE FUNCTION app.check_package_sessions();

-- Whether a package's sale still stands, its price after refunds, and what
-- its sessions have earned, before a moment (null = everything so far). Front
-- desk staff can only read the payments they entered themselves and can't read
-- refunds, but they use sessions from any package, so this reads those rows
-- for any member of the business.
CREATE FUNCTION app.package_value(p_id uuid, p_before timestamptz, OUT live boolean, OUT price bigint, OUT earned bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT pl.voided_at IS NULL AND p.voided_at IS NULL AND p.status = 'completed',
         cp.price_minor - coalesce((
           SELECT sum(rl.amount_minor) FROM refund_lines rl JOIN refunds r ON r.id = rl.refund_id
            WHERE rl.payment_line_id = cp.payment_line_id AND rl.voided_at IS NULL AND r.voided_at IS NULL
              AND r.occurred_at < coalesce(p_before, 'infinity')), 0),
         coalesce((SELECT sum(pr.value_minor) FROM package_redemptions pr
                    WHERE pr.client_package_id = cp.id AND pr.voided_at IS NULL
                      AND pr.occurred_at < coalesce(p_before, 'infinity')), 0)
    FROM client_packages cp
    JOIN payment_lines pl ON pl.id = cp.payment_line_id
    JOIN payments p ON p.id = pl.payment_id
   WHERE cp.id = p_id AND app.is_member(cp.business_id)
$$;
REVOKE ALL ON FUNCTION app.package_value(uuid, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.package_value(uuid, timestamptz) TO ledger_app;

-- ---------------------------------------------------------------------------
-- 4. Balance adjustments
-- ---------------------------------------------------------------------------
CREATE TYPE liability_kind AS ENUM ('gift_card', 'package');
CREATE TYPE adjustment_reason AS ENUM ('expired', 'correction');

CREATE TABLE liability_adjustments (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id        uuid NOT NULL REFERENCES businesses(id),
  kind               liability_kind NOT NULL,
  reason             adjustment_reason NOT NULL,
  occurred_on        date NOT NULL,
  -- Positive raises what's owed; negative lowers it.
  amount_minor       bigint NOT NULL CHECK (amount_minor <> 0),
  currency           char(3) NOT NULL,
  gift_card_id       uuid,
  client_package_id  uuid,
  note               text CHECK (char_length(note) <= 140),
  created_by         uuid REFERENCES auth.users(id) DEFAULT app.current_user_id(),
  created_at         timestamptz NOT NULL DEFAULT now(),
  voided_at          timestamptz,
  voided_by          uuid REFERENCES auth.users(id),
  UNIQUE (business_id, id),
  FOREIGN KEY (business_id, gift_card_id) REFERENCES gift_cards (business_id, id),
  FOREIGN KEY (business_id, client_package_id) REFERENCES client_packages (business_id, id),
  FOREIGN KEY (business_id, currency) REFERENCES businesses (id, currency),
  CHECK (gift_card_id IS NULL OR kind = 'gift_card'),
  CHECK (client_package_id IS NULL OR kind = 'package')
);

-- ---------------------------------------------------------------------------
-- Security. Front desk sells and redeems, so it can read balances and add
-- cards, packages and redemptions; corrections are for owners and bookkeepers.
-- ---------------------------------------------------------------------------
ALTER TABLE gift_cards            ENABLE ROW LEVEL SECURITY;
ALTER TABLE client_packages       ENABLE ROW LEVEL SECURITY;
ALTER TABLE package_redemptions   ENABLE ROW LEVEL SECURITY;
ALTER TABLE liability_adjustments ENABLE ROW LEVEL SECURITY;

CREATE POLICY gift_cards_select ON gift_cards FOR SELECT USING (app.is_member(business_id));
CREATE POLICY gift_cards_insert ON gift_cards FOR INSERT
  WITH CHECK (app.can_enter(business_id) AND created_by IS NOT DISTINCT FROM app.current_user_id());
CREATE POLICY gift_cards_update ON gift_cards FOR UPDATE USING (app.can_write(business_id));

CREATE POLICY client_packages_select ON client_packages FOR SELECT USING (app.is_member(business_id));
CREATE POLICY client_packages_insert ON client_packages FOR INSERT
  WITH CHECK (app.can_enter(business_id) AND created_by IS NOT DISTINCT FROM app.current_user_id());
CREATE POLICY client_packages_update ON client_packages FOR UPDATE USING (app.can_write(business_id));

CREATE POLICY package_redemptions_select ON package_redemptions FOR SELECT USING (app.is_member(business_id));
CREATE POLICY package_redemptions_insert ON package_redemptions FOR INSERT
  WITH CHECK (app.can_enter(business_id) AND created_by IS NOT DISTINCT FROM app.current_user_id());
CREATE POLICY package_redemptions_update ON package_redemptions FOR UPDATE USING (app.can_write(business_id));

CREATE POLICY liability_adjustments_select ON liability_adjustments FOR SELECT USING (app.can_read(business_id));
CREATE POLICY liability_adjustments_insert ON liability_adjustments FOR INSERT
  WITH CHECK (app.can_write(business_id) AND created_by IS NOT DISTINCT FROM app.current_user_id());
CREATE POLICY liability_adjustments_update ON liability_adjustments FOR UPDATE USING (app.can_write(business_id));

GRANT SELECT, INSERT ON gift_cards, client_packages, package_redemptions, liability_adjustments TO ledger_app;
GRANT UPDATE (reference, party_id, raw_event_id, voided_at) ON gift_cards TO ledger_app;
GRANT UPDATE (name, kind, party_id, sessions_total, price_minor, sold_at, expires_on, voided_at) ON client_packages TO ledger_app;
GRANT UPDATE (voided_at, voided_by, void_reason) ON package_redemptions TO ledger_app;
GRANT UPDATE (voided_at, voided_by) ON liability_adjustments TO ledger_app;
SELECT app.audit_table('gift_cards');
SELECT app.audit_table('client_packages');
SELECT app.audit_table('package_redemptions');
SELECT app.audit_table('liability_adjustments');

-- ---------------------------------------------------------------------------
-- 5. Settings and preparer questions
-- ---------------------------------------------------------------------------
CREATE TYPE gift_card_tracking AS ENUM ('total', 'per_card');
ALTER TABLE business_tax_settings ADD COLUMN gift_card_tracking gift_card_tracking NOT NULL DEFAULT 'total';

ALTER TABLE business_tax_settings DROP CONSTRAINT business_tax_settings_ask_preparer_check;
ALTER TABLE business_tax_settings ADD CONSTRAINT business_tax_settings_ask_preparer_check
  CHECK (ask_preparer <@ ARRAY['entity_type', 'accounting_basis', 'tips_in_gross_receipts',
    'revenue_presentation', 'sales_tax_in_gross_receipts', 'apply_business_use_pct',
    'sales_tax_taxable_items', 'category_tax_lines', 'receipt_threshold',
    'sales_tax_filing_frequency', 'unused_balances', 'package_revenue']);

-- The effective view gains the gift card link, at the end.
CREATE OR REPLACE VIEW effective_payment_lines WITH (security_invoker = true) AS
SELECT pl.id, pl.business_id, pl.payment_id, pl.line_key, pl.kind, pl.amount_minor,
       pl.quantity, pl.catalog_item_id,
       coalesce((app.override_value('payment_lines', pl.id, 'practitioner_party_id') #>> '{}')::uuid,
                pl.practitioner_party_id) AS practitioner_party_id,
       coalesce((app.override_value('payment_lines', pl.id, 'category_id') #>> '{}')::uuid,
                pl.category_id) AS category_id,
       p.occurred_at, p.status,
       pl.taxable, pl.sales_tax_rate_id,
       pl.gift_card_id
  FROM payment_lines pl
  JOIN payments p ON p.id = pl.payment_id
 WHERE pl.voided_at IS NULL AND p.voided_at IS NULL;
