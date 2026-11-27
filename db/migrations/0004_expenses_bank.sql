-- 0004_expenses_bank
-- Money going out (expenses with split lines and receipts) and lines from
-- bank or card statements, which later match to payouts and expenses.

-- ---------------------------------------------------------------------------
-- Expenses. incurred_on is a plain calendar date (a receipt date has no
-- time of day), unlike payments, which are UTC timestamps.
-- ---------------------------------------------------------------------------
CREATE TABLE expenses (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id         uuid NOT NULL REFERENCES businesses(id),
  incurred_on         date NOT NULL,
  vendor_party_id     uuid,
  payment_account_id  uuid,
  currency            char(3) NOT NULL,
  amount_minor        bigint NOT NULL CHECK (amount_minor > 0),
  -- Short vendor-facing memo, e.g. "March rent". Capped to discourage
  -- anything that is not a bookkeeping note.
  memo                text CHECK (length(memo) <= 140),
  source              text NOT NULL,
  external_id         text NOT NULL,
  raw_event_id        uuid NOT NULL,
  created_by          uuid REFERENCES auth.users(id) DEFAULT app.current_user_id(),
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  voided_at           timestamptz,
  voided_by           uuid REFERENCES auth.users(id),
  void_reason         text,
  UNIQUE (business_id, id),
  UNIQUE (business_id, source, external_id),
  FOREIGN KEY (business_id, raw_event_id) REFERENCES raw_events (business_id, id),
  FOREIGN KEY (business_id, currency) REFERENCES businesses (id, currency),
  FOREIGN KEY (business_id, vendor_party_id) REFERENCES parties (business_id, id),
  FOREIGN KEY (business_id, payment_account_id) REFERENCES accounts (business_id, id)
);
CREATE INDEX expenses_by_date ON expenses (business_id, incurred_on);

-- One category's share of an expense. business_use_bps is basis points
-- (10000 = 100%). How it is applied is a tax-settings toggle.
CREATE TABLE expense_lines (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id       uuid NOT NULL,
  expense_id        uuid NOT NULL,
  line_key          text NOT NULL,
  category_id       uuid,     -- null = uncategorized, shown for review
  amount_minor      bigint NOT NULL CHECK (amount_minor > 0),
  business_use_bps  integer NOT NULL DEFAULT 10000 CHECK (business_use_bps BETWEEN 0 AND 10000),
  voided_at         timestamptz,
  UNIQUE (business_id, id),
  UNIQUE (expense_id, line_key),
  FOREIGN KEY (business_id, expense_id) REFERENCES expenses (business_id, id),
  FOREIGN KEY (business_id, category_id) REFERENCES categories (business_id, id)
);

CREATE FUNCTION app.check_expense_balances() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  eid uuid := coalesce(to_jsonb(NEW)->>'expense_id', NEW.id::text)::uuid;
  e   expenses%ROWTYPE;
  total bigint;
BEGIN
  SELECT * INTO e FROM expenses WHERE id = eid;
  IF e.voided_at IS NOT NULL THEN RETURN NULL; END IF;
  SELECT coalesce(sum(amount_minor), 0) INTO total
    FROM expense_lines WHERE expense_id = eid AND voided_at IS NULL;
  IF total <> e.amount_minor THEN
    RAISE EXCEPTION 'Expense % lines total % but amount is %', eid, total, e.amount_minor;
  END IF;
  RETURN NULL;
END $$;

CREATE CONSTRAINT TRIGGER balanced AFTER INSERT OR UPDATE ON expenses
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app.check_expense_balances();
CREATE CONSTRAINT TRIGGER balanced AFTER INSERT OR UPDATE ON expense_lines
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app.check_expense_balances();

-- ---------------------------------------------------------------------------
-- Receipts: files in private Vercel Blob storage. Only the pathname is
-- stored; the app streams the file through an authenticated route after
-- checking this row is visible to the user. Replacing a receipt voids the
-- old row.
-- ---------------------------------------------------------------------------
CREATE TABLE receipts (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id            uuid NOT NULL,
  expense_id             uuid NOT NULL,
  blob_pathname          text NOT NULL UNIQUE,
  content_type           text NOT NULL CHECK (content_type IN
                           ('image/jpeg', 'image/png', 'image/heic', 'image/webp', 'application/pdf')),
  byte_size              integer NOT NULL CHECK (byte_size BETWEEN 1 AND 20000000),
  sha256                 bytea NOT NULL,
  extracted_total_minor  bigint,   -- filled by receipt extraction in Phase 4
  uploaded_by            uuid REFERENCES auth.users(id) DEFAULT app.current_user_id(),
  uploaded_at            timestamptz NOT NULL DEFAULT now(),
  voided_at              timestamptz,
  voided_by              uuid REFERENCES auth.users(id),
  UNIQUE (business_id, id),
  FOREIGN KEY (business_id, expense_id) REFERENCES expenses (business_id, id),
  -- Pathnames are always prefixed with the business id.
  CHECK (blob_pathname LIKE 'receipts/' || business_id::text || '/%')
);
CREATE INDEX receipts_expense ON receipts (expense_id) WHERE voided_at IS NULL;

-- ---------------------------------------------------------------------------
-- Bank and card transactions. Amount is signed: positive = money in,
-- negative = money out. Descriptions arrive masked by the adapter (digit runs
-- of 8+ replaced); the CHECK is a backstop that refuses unmasked ones.
-- ---------------------------------------------------------------------------
CREATE TABLE bank_transactions (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id         uuid NOT NULL REFERENCES businesses(id),
  account_id          uuid NOT NULL,
  posted_on           date NOT NULL,
  currency            char(3) NOT NULL,
  amount_minor        bigint NOT NULL CHECK (amount_minor <> 0),
  description         text NOT NULL CHECK (description !~ '[0-9]{8,}'),
  matched_payout_id   uuid,
  matched_expense_id  uuid,
  source              text NOT NULL,
  external_id         text NOT NULL,
  raw_event_id        uuid NOT NULL,
  created_by          uuid REFERENCES auth.users(id) DEFAULT app.current_user_id(),
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  voided_at           timestamptz,
  voided_by           uuid REFERENCES auth.users(id),
  void_reason         text,
  UNIQUE (business_id, id),
  UNIQUE (business_id, source, external_id),
  FOREIGN KEY (business_id, raw_event_id) REFERENCES raw_events (business_id, id),
  FOREIGN KEY (business_id, currency) REFERENCES businesses (id, currency),
  FOREIGN KEY (business_id, account_id) REFERENCES accounts (business_id, id),
  FOREIGN KEY (business_id, matched_payout_id) REFERENCES payouts (business_id, id),
  FOREIGN KEY (business_id, matched_expense_id) REFERENCES expenses (business_id, id),
  CHECK (num_nonnulls(matched_payout_id, matched_expense_id) <= 1)
);
CREATE INDEX bank_transactions_by_date ON bank_transactions (business_id, account_id, posted_on);

CREATE TRIGGER touch BEFORE UPDATE ON expenses          FOR EACH ROW EXECUTE FUNCTION app.touch();
CREATE TRIGGER touch BEFORE UPDATE ON bank_transactions FOR EACH ROW EXECUTE FUNCTION app.touch();

-- ---------------------------------------------------------------------------
-- RLS: readers see everything; owner/bookkeeper write. Staff have no access
-- to expenses, receipts or bank lines.
-- ---------------------------------------------------------------------------
ALTER TABLE expenses          ENABLE ROW LEVEL SECURITY;
ALTER TABLE expense_lines     ENABLE ROW LEVEL SECURITY;
ALTER TABLE receipts          ENABLE ROW LEVEL SECURITY;
ALTER TABLE bank_transactions ENABLE ROW LEVEL SECURITY;

CREATE POLICY expenses_select ON expenses FOR SELECT USING (app.can_read(business_id));
CREATE POLICY expenses_insert ON expenses FOR INSERT WITH CHECK (app.can_write(business_id));
CREATE POLICY expenses_update ON expenses FOR UPDATE USING (app.can_write(business_id));

CREATE POLICY expense_lines_select ON expense_lines FOR SELECT USING (app.can_read(business_id));
CREATE POLICY expense_lines_insert ON expense_lines FOR INSERT WITH CHECK (app.can_write(business_id));
CREATE POLICY expense_lines_update ON expense_lines FOR UPDATE USING (app.can_write(business_id));

CREATE POLICY receipts_select ON receipts FOR SELECT USING (app.can_read(business_id));
CREATE POLICY receipts_insert ON receipts FOR INSERT WITH CHECK (app.can_write(business_id));
CREATE POLICY receipts_update ON receipts FOR UPDATE USING (app.can_write(business_id));

CREATE POLICY bank_tx_select ON bank_transactions FOR SELECT USING (app.can_read(business_id));
CREATE POLICY bank_tx_insert ON bank_transactions FOR INSERT WITH CHECK (app.can_write(business_id));
CREATE POLICY bank_tx_update ON bank_transactions FOR UPDATE USING (app.can_write(business_id));

GRANT SELECT, INSERT, UPDATE ON expenses, expense_lines, receipts, bank_transactions TO ledger_app;

SELECT app.audit_table('expenses');
SELECT app.audit_table('expense_lines');
SELECT app.audit_table('receipts');
SELECT app.audit_table('bank_transactions');
