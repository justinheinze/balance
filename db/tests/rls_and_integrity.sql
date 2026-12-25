-- Schema tests: tenancy isolation, roles, duplicates, balances, no-delete,
-- overrides and audit. Fake data only. Run against a scratch database after
-- all migrations:  psql -v ON_ERROR_STOP=1 -f db/tests/rls_and_integrity.sql
\set QUIET on
SET client_min_messages = notice;
\pset tuples_only on
\pset format unaligned

-- ---------------------------------------------------------------- helpers
CREATE SCHEMA IF NOT EXISTS test;
GRANT USAGE ON SCHEMA test TO ledger_app;
CREATE OR REPLACE FUNCTION test.ok(label text, cond boolean) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF cond IS NOT TRUE THEN RAISE EXCEPTION 'FAIL: %', label; END IF;
  RAISE NOTICE 'ok   %', label;
END $$;
-- Runs sql, then fires the deferred (commit-time) checks, and passes only if
-- something refused it. Everything it did is rolled back either way.
CREATE OR REPLACE FUNCTION test.fails(label text, sql text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  BEGIN
    EXECUTE sql;
    SET CONSTRAINTS ALL IMMEDIATE;
    SET CONSTRAINTS ALL DEFERRED;
  EXCEPTION WHEN OTHERS THEN
    RAISE NOTICE 'ok   % (refused: %)', label, left(SQLERRM, 80);
    RETURN;
  END;
  RAISE EXCEPTION 'FAIL: % (was allowed)', label;
END $$;
CREATE OR REPLACE FUNCTION test.act_as(u uuid, b uuid) RETURNS void LANGUAGE sql AS $$
  SELECT set_config('app.user_id', u::text, false), set_config('app.business_id', b::text, false);
$$;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA test TO ledger_app;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'test_app_login') THEN
    CREATE ROLE test_app_login LOGIN IN ROLE ledger_app;
  END IF;
END $$;

-- ------------------------------------------------- fixtures (as migration owner)
-- Business A: Willow Wellness (fake). Business B: Cedar Spa (fake).
INSERT INTO businesses (id, name, entity_type) VALUES
  ('a0000000-0000-0000-0000-000000000000', 'Willow Wellness (fake)', 'single_member_llc'),
  ('b0000000-0000-0000-0000-000000000000', 'Cedar Spa (fake)', 'sole_proprietor');
INSERT INTO business_tax_settings (business_id) VALUES
  ('a0000000-0000-0000-0000-000000000000'), ('b0000000-0000-0000-0000-000000000000');
INSERT INTO auth.users (id, email) VALUES
  ('a1000000-0000-0000-0000-000000000000', 'owner@willow.example'),
  ('a2000000-0000-0000-0000-000000000000', 'frontdesk@willow.example'),
  ('a3000000-0000-0000-0000-000000000000', 'cpa@ledger.example'),
  ('b1000000-0000-0000-0000-000000000000', 'owner@cedar.example');
INSERT INTO memberships (business_id, user_id, role) VALUES
  ('a0000000-0000-0000-0000-000000000000', 'a1000000-0000-0000-0000-000000000000', 'owner'),
  ('a0000000-0000-0000-0000-000000000000', 'a2000000-0000-0000-0000-000000000000', 'staff'),
  ('a0000000-0000-0000-0000-000000000000', 'a3000000-0000-0000-0000-000000000000', 'accountant'),
  ('b0000000-0000-0000-0000-000000000000', 'b1000000-0000-0000-0000-000000000000', 'owner');
INSERT INTO categories (id, business_id, name, type, on_pnl) VALUES
  ('ac100000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-000000000000', 'Massage services', 'income', true),
  ('ac200000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-000000000000', 'Tips held for practitioners', 'liability', false),
  ('ac300000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-000000000000', 'Supplies', 'expense', true),
  ('ac400000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-000000000000', 'Laundry', 'expense', true),
  ('bc100000-0000-0000-0000-000000000000', 'b0000000-0000-0000-0000-000000000000', 'Services', 'income', true);

SET ROLE test_app_login;

-- ---------------------------------------------------------------- owner A
SELECT test.act_as('a1000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-000000000000');

INSERT INTO raw_events (id, business_id, source, external_id, payload, received_by) VALUES
  ('ae100000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-000000000000', 'manual', 'form-0001',
   '{"total": 13500, "client": "Pat Example"}', 'a1000000-0000-0000-0000-000000000000');
INSERT INTO parties (id, business_id, type, display_name, source, external_id, raw_event_id) VALUES
  ('a9100000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-000000000000', 'client', 'Pat Example',
   'manual', 'form-0001:client', 'ae100000-0000-0000-0000-000000000000');

BEGIN;
INSERT INTO payments (id, business_id, occurred_at, party_id, currency, gross_minor, source, external_id, raw_event_id)
VALUES ('a7100000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-000000000000', now(),
        'a9100000-0000-0000-0000-000000000000', 'USD', 13500, 'manual', 'form-0001', 'ae100000-0000-0000-0000-000000000000');
INSERT INTO payment_lines (id, business_id, payment_id, line_key, kind, amount_minor, category_id) VALUES
  ('a7110000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-000000000000', 'a7100000-0000-0000-0000-000000000000', '1', 'service', 11000, 'ac100000-0000-0000-0000-000000000000'),
  ('a7120000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-000000000000', 'a7100000-0000-0000-0000-000000000000', '2', 'discount', -1000, 'ac100000-0000-0000-0000-000000000000'),
  ('a7130000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-000000000000', 'a7100000-0000-0000-0000-000000000000', '3', 'tip', 3500, 'ac200000-0000-0000-0000-000000000000');
INSERT INTO payment_tenders (business_id, payment_id, tender_key, tender, amount_minor, card_brand, card_last_four) VALUES
  ('a0000000-0000-0000-0000-000000000000', 'a7100000-0000-0000-0000-000000000000', '1', 'gift_card', 5000, NULL, NULL),
  ('a0000000-0000-0000-0000-000000000000', 'a7100000-0000-0000-0000-000000000000', '2', 'card', 8500, 'visa', '4242');
COMMIT;
SELECT test.ok('owner records a split payment with split tender', (SELECT count(*) FROM payment_lines) = 3);

-- Duplicates
INSERT INTO raw_events (business_id, source, external_id, payload, received_by) VALUES
  ('a0000000-0000-0000-0000-000000000000', 'manual', 'form-0001', '{"client": "Pat Example", "total": 13500}', 'a1000000-0000-0000-0000-000000000000')
  ON CONFLICT DO NOTHING;
SELECT test.ok('replaying an identical raw event (keys reordered) is a no-op', (SELECT count(*) FROM raw_events) = 1);
INSERT INTO raw_events (business_id, source, external_id, payload, received_by) VALUES
  ('a0000000-0000-0000-0000-000000000000', 'manual', 'form-0001', '{"client": "Pat Example", "total": 14000}', 'a1000000-0000-0000-0000-000000000000');
SELECT test.ok('a changed version of the same record is kept as a new raw event', (SELECT count(*) FROM raw_events) = 2);
SELECT test.fails('second payment with same (business, source, external_id)', $$
  INSERT INTO payments (business_id, occurred_at, currency, gross_minor, source, external_id, raw_event_id)
  VALUES ('a0000000-0000-0000-0000-000000000000', now(), 'USD', 0, 'manual', 'form-0001', 'ae100000-0000-0000-0000-000000000000') $$);
SELECT test.fails('raw events cannot be edited', $$ UPDATE raw_events SET payload = '{}' $$);
SELECT test.fails('raw events cannot be deleted', $$ DELETE FROM raw_events $$);

-- Balances and signs
SELECT test.fails('payment whose lines do not add up to gross', $$
  UPDATE payment_lines SET amount_minor = 12000 WHERE line_key = '1' $$);
SELECT test.fails('discount line must be negative', $$
  UPDATE payment_lines SET amount_minor = 1000 WHERE line_key = '2' $$);
SELECT test.fails('money in another currency than the business', $$
  INSERT INTO payments (business_id, occurred_at, currency, gross_minor, source, external_id, raw_event_id)
  VALUES ('a0000000-0000-0000-0000-000000000000', now(), 'CAD', 0, 'manual', 'x', 'ae100000-0000-0000-0000-000000000000') $$);
SELECT test.fails('full card number in last_four', $$
  UPDATE payment_tenders SET card_last_four = '4242424242424242' WHERE tender_key = '2' $$);

-- Refunds
BEGIN;
INSERT INTO refunds (id, business_id, payment_id, occurred_at, currency, amount_minor, tender, source, external_id, raw_event_id)
VALUES ('a7200000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-000000000000', 'a7100000-0000-0000-0000-000000000000',
        now(), 'USD', 3500, 'card', 'manual', 'refund-0001', 'ae100000-0000-0000-0000-000000000000');
INSERT INTO refund_lines (business_id, refund_id, payment_line_id, line_key, amount_minor) VALUES
  ('a0000000-0000-0000-0000-000000000000', 'a7200000-0000-0000-0000-000000000000', 'a7130000-0000-0000-0000-000000000000', '1', 3500);
COMMIT;
SELECT test.ok('refund reversing the tip line', (SELECT count(*) FROM refund_lines) = 1);
SELECT test.fails('refunding the same line beyond its amount', $$
  INSERT INTO refunds (id, business_id, payment_id, occurred_at, currency, amount_minor, tender, source, external_id, raw_event_id)
  VALUES ('a7300000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-000000000000', 'a7100000-0000-0000-0000-000000000000',
          now(), 'USD', 100, 'card', 'manual', 'refund-0002', 'ae100000-0000-0000-0000-000000000000');
  INSERT INTO refund_lines (business_id, refund_id, payment_line_id, line_key, amount_minor) VALUES
  ('a0000000-0000-0000-0000-000000000000', 'a7300000-0000-0000-0000-000000000000', 'a7130000-0000-0000-0000-000000000000', '1', 100) $$);

-- Void, never delete
SELECT test.fails('deleting a payment', $$ DELETE FROM payments $$);

-- Expenses, split override and effective view
INSERT INTO raw_events (id, business_id, source, external_id, payload, received_by) VALUES
  ('ae200000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-000000000000', 'csv', 'row-hash-1', '{"amount": "84.00"}', 'a1000000-0000-0000-0000-000000000000');
BEGIN;
INSERT INTO expenses (id, business_id, incurred_on, currency, amount_minor, source, external_id, raw_event_id)
VALUES ('a8100000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-000000000000', '2026-11-20', 'USD', 8400, 'csv', 'row-hash-1', 'ae200000-0000-0000-0000-000000000000');
INSERT INTO expense_lines (business_id, expense_id, line_key, category_id, amount_minor)
VALUES ('a0000000-0000-0000-0000-000000000000', 'a8100000-0000-0000-0000-000000000000', '1', 'ac300000-0000-0000-0000-000000000000', 8400);
COMMIT;
SELECT test.fails('split override that does not add up to the expense', $$
  INSERT INTO overrides (business_id, record_table, record_id, field, value) VALUES
  ('a0000000-0000-0000-0000-000000000000', 'expenses', 'a8100000-0000-0000-0000-000000000000', 'lines',
   '[{"line_key":"s1","category_id":"ac300000-0000-0000-0000-000000000000","amount_minor":5000}]') $$);
INSERT INTO overrides (business_id, record_table, record_id, field, value) VALUES
  ('a0000000-0000-0000-0000-000000000000', 'expenses', 'a8100000-0000-0000-0000-000000000000', 'lines',
   '[{"line_key":"s1","category_id":"ac300000-0000-0000-0000-000000000000","amount_minor":5000},
     {"line_key":"s2","category_id":"ac400000-0000-0000-0000-000000000000","amount_minor":3400}]');
SELECT test.ok('split override replaces the source lines in the effective view',
  (SELECT count(*) FROM effective_expense_lines WHERE expense_id = 'a8100000-0000-0000-0000-000000000000') = 2);
SELECT test.fails('override pointing at another business''s category', $$
  INSERT INTO overrides (business_id, record_table, record_id, field, value)
  SELECT 'a0000000-0000-0000-0000-000000000000', 'payment_lines', 'a7110000-0000-0000-0000-000000000000', 'category_id', '"bc100000-0000-0000-0000-000000000000"' $$);
SELECT test.fails('override of a field not on the allow list', $$
  INSERT INTO overrides (business_id, record_table, record_id, field, value) VALUES
  ('a0000000-0000-0000-0000-000000000000', 'payments', 'a7100000-0000-0000-0000-000000000000', 'gross_minor', '0') $$);

SELECT test.fails('bank description with an unmasked account number', $$
  INSERT INTO accounts (id, business_id, type, nickname, last_four, currency) VALUES
  ('aa100000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-000000000000', 'checking', 'Operating', '1234', 'USD');
  INSERT INTO bank_transactions (business_id, account_id, posted_on, currency, amount_minor, description, source, external_id, raw_event_id)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'aa100000-0000-0000-0000-000000000000', '2026-11-21', 'USD', -8400,
          'TRANSFER TO 000123456789', 'csv', 'r2', 'ae200000-0000-0000-0000-000000000000') $$);

-- The journal: every entry balances, and a posted entry is voided, never changed
BEGIN;
INSERT INTO journal_entries (id, business_id, entry_on, memo) VALUES
  ('a6100000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-000000000000', '2026-11-30', 'Depreciation, massage table (fake)');
INSERT INTO journal_lines (business_id, entry_id, position, category_id, system_account, debit_minor, credit_minor) VALUES
  ('a0000000-0000-0000-0000-000000000000', 'a6100000-0000-0000-0000-000000000000', 0, 'ac300000-0000-0000-0000-000000000000', NULL, 5000, 0),
  ('a0000000-0000-0000-0000-000000000000', 'a6100000-0000-0000-0000-000000000000', 1, NULL, 'owner', 0, 5000);
COMMIT;
SELECT test.ok('owner posts a balanced journal entry', (SELECT count(*) FROM journal_lines) = 2);
SELECT test.fails('journal entry whose debits and credits differ', $$
  INSERT INTO journal_entries (id, business_id, entry_on, memo) VALUES ('a6200000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-000000000000', '2026-11-30', 'Lopsided');
  INSERT INTO journal_lines (business_id, entry_id, position, system_account, debit_minor, credit_minor) VALUES
  ('a0000000-0000-0000-0000-000000000000', 'a6200000-0000-0000-0000-000000000000', 0, 'cash', 5000, 0),
  ('a0000000-0000-0000-0000-000000000000', 'a6200000-0000-0000-0000-000000000000', 1, 'owner', 0, 4000) $$);
SELECT test.fails('journal entry with a single line', $$
  INSERT INTO journal_entries (id, business_id, entry_on, memo) VALUES ('a6300000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-000000000000', '2026-11-30', 'One-sided');
  INSERT INTO journal_lines (business_id, entry_id, position, system_account, debit_minor, credit_minor) VALUES
  ('a0000000-0000-0000-0000-000000000000', 'a6300000-0000-0000-0000-000000000000', 0, 'cash', 5000, 0) $$);
SELECT test.fails('journal line that is both a debit and a credit', $$
  INSERT INTO journal_entries (id, business_id, entry_on, memo) VALUES ('a6400000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-000000000000', '2026-11-30', 'Both sides');
  INSERT INTO journal_lines (business_id, entry_id, position, system_account, debit_minor, credit_minor) VALUES
  ('a0000000-0000-0000-0000-000000000000', 'a6400000-0000-0000-0000-000000000000', 0, 'cash', 5000, 5000),
  ('a0000000-0000-0000-0000-000000000000', 'a6400000-0000-0000-0000-000000000000', 1, 'owner', 0, 0) $$);
SELECT test.fails('adding a line to an entry posted earlier', $$
  INSERT INTO journal_lines (business_id, entry_id, position, system_account, debit_minor, credit_minor) VALUES
  ('a0000000-0000-0000-0000-000000000000', 'a6100000-0000-0000-0000-000000000000', 2, 'cash', 100, 0) $$);
SELECT test.fails('changing a posted journal entry', $$ UPDATE journal_entries SET memo = 'Changed' $$);
SELECT test.fails('changing a posted journal line', $$ UPDATE journal_lines SET debit_minor = 1 WHERE position = 0 $$);
SELECT test.fails('deleting a journal entry', $$ DELETE FROM journal_entries $$);
SELECT test.fails('journal line pointing at another business''s category', $$
  INSERT INTO journal_entries (id, business_id, entry_on, memo) VALUES ('a6500000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-000000000000', '2026-11-30', 'Borrowed category');
  INSERT INTO journal_lines (business_id, entry_id, position, category_id, system_account, debit_minor, credit_minor) VALUES
  ('a0000000-0000-0000-0000-000000000000', 'a6500000-0000-0000-0000-000000000000', 0, 'bc100000-0000-0000-0000-000000000000', NULL, 100, 0),
  ('a0000000-0000-0000-0000-000000000000', 'a6500000-0000-0000-0000-000000000000', 1, NULL, 'owner', 0, 100) $$);


-- ---------------------------------------------------------------- staff A
SELECT test.act_as('a2000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-000000000000');
SELECT test.ok('staff cannot see payments entered by others', (SELECT count(*) FROM payments) = 0);
SELECT test.ok('staff cannot see expenses', (SELECT count(*) FROM expenses) = 0);
INSERT INTO raw_events (id, business_id, source, external_id, payload, received_by) VALUES
  ('ae300000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-000000000000', 'manual', 'form-0002', '{"total": 9000}', 'a2000000-0000-0000-0000-000000000000');
BEGIN;
INSERT INTO payments (id, business_id, occurred_at, currency, gross_minor, source, external_id, raw_event_id)
VALUES ('a7400000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-000000000000', now(), 'USD', 9000, 'manual', 'form-0002', 'ae300000-0000-0000-0000-000000000000');
INSERT INTO payment_lines (business_id, payment_id, line_key, kind, amount_minor)
VALUES ('a0000000-0000-0000-0000-000000000000', 'a7400000-0000-0000-0000-000000000000', '1', 'service', 9000);
INSERT INTO payment_tenders (business_id, payment_id, tender_key, tender, amount_minor)
VALUES ('a0000000-0000-0000-0000-000000000000', 'a7400000-0000-0000-0000-000000000000', '1', 'cash', 9000);
COMMIT;
SELECT test.ok('staff records a payment and sees only their own', (SELECT count(*) FROM payments) = 1);
WITH u AS (UPDATE payments SET voided_at = now() WHERE id = 'a7400000-0000-0000-0000-000000000000' RETURNING 1)
SELECT test.ok('staff cannot edit or void a payment, even their own', (SELECT count(*) FROM u) = 0);
SELECT test.fails('staff cannot add an expense category', $$
  INSERT INTO categories (business_id, name, type, on_pnl) VALUES ('a0000000-0000-0000-0000-000000000000', 'X', 'expense', true) $$);

SELECT test.ok('staff cannot see the journal', (SELECT count(*) FROM journal_entries) + (SELECT count(*) FROM journal_lines) = 0);
SELECT test.fails('staff cannot post a journal entry', $$
  INSERT INTO journal_entries (id, business_id, entry_on, memo) VALUES ('a6600000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-000000000000', '2026-11-30', 'Front desk');
  INSERT INTO journal_lines (business_id, entry_id, position, system_account, debit_minor, credit_minor) VALUES
  ('a0000000-0000-0000-0000-000000000000', 'a6600000-0000-0000-0000-000000000000', 0, 'cash', 100, 0),
  ('a0000000-0000-0000-0000-000000000000', 'a6600000-0000-0000-0000-000000000000', 1, 'owner', 0, 100) $$);
SELECT test.fails('staff cannot read the billing account', $$ SELECT * FROM app.billing_account('a0000000-0000-0000-0000-000000000000') $$);
SELECT test.fails('staff cannot delete the business', $$ SELECT app.delete_business('a0000000-0000-0000-0000-000000000000', 'Willow Wellness (fake)') $$);

-- ---------------------------------------------------------------- accountant A
SELECT test.act_as('a3000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-000000000000');
SELECT test.ok('accountant reads all payments', (SELECT count(*) FROM payments) = 2);
SELECT test.ok('accountant reads the audit log', (SELECT count(*) FROM audit_log WHERE actor_user_id IS NOT NULL) > 0);
SELECT test.fails('accountant cannot record a payment', $$
  INSERT INTO raw_events (business_id, source, external_id, payload, received_by) VALUES
  ('a0000000-0000-0000-0000-000000000000', 'manual', 'form-9', '{}', 'a3000000-0000-0000-0000-000000000000') $$);

SELECT test.ok('accountant reads the journal', (SELECT count(*) FROM journal_entries) = 1 AND (SELECT count(*) FROM journal_lines) = 2);
SELECT test.fails('accountant cannot post a journal entry', $$
  INSERT INTO journal_entries (id, business_id, entry_on, memo) VALUES ('a6700000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-000000000000', '2026-11-30', 'Adjustment');
  INSERT INTO journal_lines (business_id, entry_id, position, system_account, debit_minor, credit_minor) VALUES
  ('a0000000-0000-0000-0000-000000000000', 'a6700000-0000-0000-0000-000000000000', 0, 'cash', 100, 0),
  ('a0000000-0000-0000-0000-000000000000', 'a6700000-0000-0000-0000-000000000000', 1, 'owner', 0, 100) $$);
WITH u AS (UPDATE journal_entries SET voided_at = now(), voided_by = 'a3000000-0000-0000-0000-000000000000' RETURNING 1)
SELECT test.ok('accountant cannot void a journal entry', (SELECT count(*) FROM u) = 0);

-- ---------------------------------------------------------------- owner B
SELECT test.act_as('b1000000-0000-0000-0000-000000000000', 'b0000000-0000-0000-0000-000000000000');
SELECT test.ok('another business sees none of A''s payments', (SELECT count(*) FROM payments) = 0);
SELECT test.ok('another business sees none of A''s raw events', (SELECT count(*) FROM raw_events) = 0);
SELECT test.act_as('b1000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-000000000000');
SELECT test.ok('selecting a business you are not a member of shows nothing',
  (SELECT count(*) FROM payments) + (SELECT count(*) FROM categories) + (SELECT count(*) FROM businesses) = 0);
SELECT test.fails('writing into a business you are not a member of', $$
  INSERT INTO categories (business_id, name, type, on_pnl) VALUES ('a0000000-0000-0000-0000-000000000000', 'Y', 'income', true) $$);
SELECT test.act_as('b1000000-0000-0000-0000-000000000000', 'b0000000-0000-0000-0000-000000000000');
SELECT test.fails('pointing at another business''s client by id', $$
  INSERT INTO raw_events (id, business_id, source, external_id, payload, received_by) VALUES
  ('be100000-0000-0000-0000-000000000000', 'b0000000-0000-0000-0000-000000000000', 'manual', 'f1', '{}', 'b1000000-0000-0000-0000-000000000000');
  INSERT INTO payments (business_id, occurred_at, party_id, currency, gross_minor, source, external_id, raw_event_id)
  VALUES ('b0000000-0000-0000-0000-000000000000', now(), 'a9100000-0000-0000-0000-000000000000', 'USD', 0, 'manual', 'f1', 'be100000-0000-0000-0000-000000000000') $$);

SELECT test.ok('another business sees none of A''s journal', (SELECT count(*) FROM journal_entries) + (SELECT count(*) FROM journal_lines) = 0);
SELECT test.fails('an owner of another business cannot delete this one', $$ SELECT app.delete_business('a0000000-0000-0000-0000-000000000000', 'Willow Wellness (fake)') $$);

-- ---------------------------------------------------------------- a hosted copy
-- Paying for a hosted copy, what it has used, what went wrong and who is
-- active are kept where the app's own login can't reach them: it asks through
-- functions, and the database decides.
SELECT test.act_as('a1000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-000000000000');
SELECT test.fails('the app cannot read billing rows itself', $$ SELECT * FROM business_billing $$);
SELECT test.fails('the app cannot give a business a longer trial itself', $$
  INSERT INTO business_billing (business_id, trial_ends_at) VALUES ('a0000000-0000-0000-0000-000000000000', now() + interval '10 years') $$);
SELECT test.fails('the app cannot read usage counts itself', $$ SELECT * FROM usage_counts $$);
SELECT test.fails('the app cannot read noted failures itself', $$ SELECT * FROM app_errors $$);
SELECT test.fails('the app cannot read last activity itself', $$ SELECT * FROM business_activity $$);
SELECT test.ok('the first question starts the free trial and leaves the business open',
  (SELECT NOT locked AND trial_ends_at > now() + interval '29 days' FROM app.billing_state('a0000000-0000-0000-0000-000000000000', 30)));
SELECT test.ok('asking again does not start the trial over',
  (SELECT trial_ends_at < now() + interval '31 days' FROM app.billing_state('a0000000-0000-0000-0000-000000000000', 90)));
SELECT test.ok('an owner reads the billing account', (SELECT count(*) FROM app.billing_account('a0000000-0000-0000-0000-000000000000')) = 1);
SELECT test.ok('a count stops at its limit', app.usage_take('a0000000-0000-0000-0000-000000000000', 'receipt_reads', 2) AND app.usage_take('a0000000-0000-0000-0000-000000000000', 'receipt_reads', 2) AND NOT app.usage_take('a0000000-0000-0000-0000-000000000000', 'receipt_reads', 2));
SELECT test.fails('the wrong name does not delete a business', $$ SELECT app.delete_business('a0000000-0000-0000-0000-000000000000', 'Cedar Spa (fake)') $$);
SELECT test.fails('a business cannot be deleted directly', $$ DELETE FROM businesses WHERE id = 'a0000000-0000-0000-0000-000000000000' $$);

-- The trial runs out (set here as the migration owner; the app has no way to).
RESET ROLE;
UPDATE business_billing SET trial_ends_at = now() - interval '1 minute' WHERE business_id = 'a0000000-0000-0000-0000-000000000000';
SET ROLE test_app_login;
SELECT test.act_as('a1000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-000000000000');
SELECT test.ok('a business whose trial has run out is read-only', (SELECT locked FROM app.billing_state('a0000000-0000-0000-0000-000000000000', 30)));
SELECT test.fails('once the app asks, a read-only business refuses every write', $$
  SELECT app.billing_gate('a0000000-0000-0000-0000-000000000000', 30);
  INSERT INTO categories (business_id, name, type, on_pnl) VALUES ('a0000000-0000-0000-0000-000000000000', 'Z', 'expense', true) $$);
BEGIN;
DO $$ BEGIN PERFORM app.billing_gate('a0000000-0000-0000-0000-000000000000', 30); END $$;
SELECT test.ok('and everything is still there to read', (SELECT count(*) FROM payments) = 2 AND (SELECT count(*) FROM journal_entries) = 1);
COMMIT;
SELECT test.ok('a paid subscription opens it again', app.billing_record('a0000000-0000-0000-0000-000000000000', 'cus_fake', 'sub_fake', 'active', now() + interval '30 days', false, 30)
  AND (SELECT NOT locked AND subscribed FROM app.billing_state('a0000000-0000-0000-0000-000000000000', 30)));
BEGIN;
DO $$ BEGIN PERFORM app.billing_gate('a0000000-0000-0000-0000-000000000000', 30); END $$;
INSERT INTO categories (business_id, name, type, on_pnl) VALUES ('a0000000-0000-0000-0000-000000000000', 'Paid again', 'expense', true);
COMMIT;
SELECT test.ok('and it takes entries again', (SELECT count(*) FROM categories WHERE name = 'Paid again') = 1);

-- Leaving: an owner who types the name takes the business and everything in it away.
SELECT test.act_as('b1000000-0000-0000-0000-000000000000', 'b0000000-0000-0000-0000-000000000000');
SELECT app.delete_business('b0000000-0000-0000-0000-000000000000', ' cedar spa (FAKE) ');
RESET ROLE;
SELECT test.ok('an owner who types its name deletes a business and everything in it',
  (SELECT count(*) FROM businesses WHERE id = 'b0000000-0000-0000-0000-000000000000') + (SELECT count(*) FROM categories WHERE business_id = 'b0000000-0000-0000-0000-000000000000')
  + (SELECT count(*) FROM memberships WHERE business_id = 'b0000000-0000-0000-0000-000000000000') + (SELECT count(*) FROM audit_log WHERE business_id = 'b0000000-0000-0000-0000-000000000000') = 0);
SELECT test.ok('and leaves the other business as it was', (SELECT count(*) FROM payments WHERE business_id = 'a0000000-0000-0000-0000-000000000000') = 2);
SET ROLE test_app_login;

-- ---------------------------------------------------------------- no context
DO $$ BEGIN PERFORM set_config('app.user_id', '', false), set_config('app.business_id', '', false); END $$;
SELECT test.ok('no request context sees nothing', (SELECT count(*) FROM payments) + (SELECT count(*) FROM businesses) = 0);

RESET ROLE;
\echo 'All schema tests passed.'
