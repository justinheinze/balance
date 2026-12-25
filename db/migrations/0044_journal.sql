-- 0044_journal
-- Double-entry books: a journal a person can post to, beside the entries
-- balance already works out for itself.
--
-- Every payment, refund, fee, deposit, expense, invoice and item already
-- says where money came from and where it went. src/core/journal.ts reads
-- them as balanced entries (what was earned or spent on one side, the bank,
-- card or money on its way on the other), so the balance sheet and the
-- profit and loss are two readings of the same records and cannot disagree.
-- Nothing is stored twice for that.
--
-- What the records can't know is stored here: what the accounts held on the
-- day the books start (opening balances), and anything an accountant adds by
-- hand, such as depreciation or a loan's interest and principal.
--
--   journal_entries  one dated entry with a memo. Voided, never deleted.
--   journal_lines    its lines: an account and a debit or a credit. The
--                    account is a category, a bank or card account, or one of
--                    the few accounts balance keeps itself (named below).
--
-- An entry must balance: debits equal credits, checked when the transaction
-- commits. Lines can't be changed after they're written; to fix an entry,
-- void it and post another. The books lock applies by the entry's date.
-- No platform names appear here.

CREATE TABLE journal_entries (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id  uuid NOT NULL REFERENCES businesses(id),
  entry_on     date NOT NULL,
  memo         text NOT NULL CHECK (char_length(btrim(memo)) BETWEEN 1 AND 200),
  -- The entry that says what each account held when the books start.
  opening      boolean NOT NULL DEFAULT false,
  created_by   uuid NOT NULL REFERENCES auth.users(id) DEFAULT app.current_user_id(),
  created_at   timestamptz NOT NULL DEFAULT now(),
  voided_at    timestamptz,
  voided_by    uuid REFERENCES auth.users(id),
  void_reason  text CHECK (char_length(void_reason) <= 140),
  UNIQUE (business_id, id)
);
CREATE INDEX journal_entries_by_date ON journal_entries (business_id, entry_on) WHERE voided_at IS NULL;

CREATE TABLE journal_lines (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id     uuid NOT NULL,
  entry_id        uuid NOT NULL,
  position        smallint NOT NULL CHECK (position BETWEEN 0 AND 199),
  -- Exactly one of these names the account.
  category_id     uuid,
  account_id      uuid,
  -- An account balance keeps itself (src/core/journal.ts, SYSTEM_ACCOUNTS).
  system_account  text CHECK (system_account IN
                    ('opening', 'cash', 'on_the_way', 'unassigned', 'receivable', 'inventory', 'paid_ahead', 'owner', 'corrections')),
  debit_minor     bigint NOT NULL DEFAULT 0 CHECK (debit_minor >= 0),
  credit_minor    bigint NOT NULL DEFAULT 0 CHECK (credit_minor >= 0),
  note            text CHECK (char_length(note) <= 140),
  UNIQUE (business_id, id),
  UNIQUE (entry_id, position),
  FOREIGN KEY (business_id, entry_id) REFERENCES journal_entries (business_id, id),
  FOREIGN KEY (business_id, category_id) REFERENCES categories (business_id, id),
  FOREIGN KEY (business_id, account_id) REFERENCES accounts (business_id, id),
  CHECK (num_nonnulls(category_id, account_id, system_account) = 1),
  -- A line is a debit or a credit, never both and never nothing.
  CHECK ((debit_minor = 0) <> (credit_minor = 0))
);
CREATE INDEX journal_lines_entry ON journal_lines (entry_id);

-- Debits equal credits, and an entry has at least two lines. Checked at
-- COMMIT, so an entry and its lines can be written in any order.
CREATE FUNCTION app.check_journal_balances() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  eid uuid := coalesce(to_jsonb(NEW)->>'entry_id', NEW.id::text)::uuid;
  e   journal_entries%ROWTYPE;
  n int; debits bigint; credits bigint;
BEGIN
  SELECT * INTO e FROM journal_entries WHERE id = eid;
  IF e.voided_at IS NOT NULL THEN RETURN NULL; END IF;
  SELECT count(*), coalesce(sum(debit_minor), 0), coalesce(sum(credit_minor), 0) INTO n, debits, credits
    FROM journal_lines WHERE entry_id = eid;
  IF n < 2 THEN
    RAISE EXCEPTION 'A journal entry needs at least two lines' USING ERRCODE = 'check_violation';
  END IF;
  IF debits <> credits THEN
    RAISE EXCEPTION 'The entry doesn''t balance: debits are % and credits are %', debits, credits USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER balanced AFTER INSERT ON journal_entries
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app.check_journal_balances();
CREATE CONSTRAINT TRIGGER balanced AFTER INSERT ON journal_lines
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app.check_journal_balances();

-- A line is only ever written with its entry, in the same transaction (an
-- entry's created_at is the moment its transaction began): none can be
-- slipped into an entry made earlier, which would change books already read.
CREATE FUNCTION app.journal_line_with_entry() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM journal_entries e
                  WHERE e.id = NEW.entry_id AND e.business_id = NEW.business_id AND e.created_at = transaction_timestamp()) THEN
    RAISE EXCEPTION 'Journal lines are written with their entry. Void the entry and post another to change it.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER with_entry BEFORE INSERT ON journal_lines FOR EACH ROW EXECUTE FUNCTION app.journal_line_with_entry();

-- Only the void columns of an entry ever change.
CREATE FUNCTION app.journal_entry_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (to_jsonb(NEW) - 'voided_at' - 'voided_by' - 'void_reason') IS DISTINCT FROM
     (to_jsonb(OLD) - 'voided_at' - 'voided_by' - 'void_reason') THEN
    RAISE EXCEPTION 'A journal entry can be voided, not changed' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.voided_at IS NOT NULL AND NEW.voided_at IS NULL THEN
    RAISE EXCEPTION 'A voided journal entry stays voided. Post it again instead.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard BEFORE UPDATE ON journal_entries FOR EACH ROW EXECUTE FUNCTION app.journal_entry_guard();

-- The books lock goes by the entry's date (0031_books_lock).
CREATE TRIGGER books_lock BEFORE INSERT OR UPDATE ON journal_entries
  FOR EACH ROW EXECUTE FUNCTION app.refuse_locked('entry_on');

-- ---------------------------------------------------------------------------
-- Security: whoever can read the books reads the journal; owners and
-- bookkeepers post and void. Front desk staff have no access.
-- ---------------------------------------------------------------------------
ALTER TABLE journal_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE journal_lines   ENABLE ROW LEVEL SECURITY;

CREATE POLICY journal_entries_select ON journal_entries FOR SELECT
  USING (business_id = app.current_business_id() AND (SELECT app.role_in('{owner,bookkeeper,accountant}')));
CREATE POLICY journal_entries_insert ON journal_entries FOR INSERT
  WITH CHECK (app.can_write(business_id) AND created_by = app.current_user_id() AND voided_at IS NULL
              AND created_at = transaction_timestamp());
CREATE POLICY journal_entries_update ON journal_entries FOR UPDATE USING (app.can_write(business_id));

CREATE POLICY journal_lines_select ON journal_lines FOR SELECT
  USING (business_id = app.current_business_id() AND (SELECT app.role_in('{owner,bookkeeper,accountant}')));
CREATE POLICY journal_lines_insert ON journal_lines FOR INSERT WITH CHECK (app.can_write(business_id));

GRANT SELECT, INSERT ON journal_entries, journal_lines TO ledger_app;
GRANT UPDATE (voided_at, voided_by, void_reason) ON journal_entries TO ledger_app;

SELECT app.audit_table('journal_entries');
SELECT app.audit_table('journal_lines');
