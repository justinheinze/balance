-- 0031_books_lock
-- Locking a closed period. Once a year has gone to the preparer, the owner
-- can lock the books through a date. After that, nothing dated on or before
-- it can be added or changed until an owner unlocks: not by a person, an
-- import, a feed or an assistant. The rule lives here, in the database, so
-- no path around the app can miss it.
--
-- What "dated" means follows the reports: a payment, refund or fee by the
-- business's local day it happened; an expense by the day it was incurred; a
-- deposit by the day it arrived; lines and tenders by their parent; and a
-- changed category by the entry it changes. Attaching a receipt to a locked
-- expense and matching bank lines are still allowed: neither changes a total.

ALTER TABLE businesses ADD COLUMN locked_through date;
COMMENT ON COLUMN businesses.locked_through IS 'Entries dated on or before this day cannot be added or changed. Null = nothing locked.';

-- The books date of one row, given how its table is dated.
CREATE FUNCTION app.books_date(b uuid, how text, r jsonb) RETURNS date
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT CASE how
    WHEN 'occurred_at' THEN app.local_date(b, (r->>'occurred_at')::timestamptz)
    WHEN 'payment' THEN (SELECT app.local_date(b, p.occurred_at) FROM payments p WHERE p.id = (r->>'payment_id')::uuid)
    WHEN 'refund'  THEN (SELECT app.local_date(b, x.occurred_at) FROM refunds x WHERE x.id = (r->>'refund_id')::uuid)
    WHEN 'expense' THEN (SELECT e.incurred_on FROM expenses e WHERE e.id = (r->>'expense_id')::uuid)
    WHEN 'override' THEN CASE r->>'record_table'
      WHEN 'payment_lines' THEN (SELECT app.local_date(b, p.occurred_at) FROM payment_lines l JOIN payments p ON p.id = l.payment_id WHERE l.id = (r->>'record_id')::uuid)
      WHEN 'expense_lines' THEN (SELECT e.incurred_on FROM expense_lines l JOIN expenses e ON e.id = l.expense_id WHERE l.id = (r->>'record_id')::uuid)
      WHEN 'fees' THEN (SELECT app.local_date(b, f.occurred_at) FROM fees f WHERE f.id = (r->>'record_id')::uuid)
      WHEN 'payments' THEN (SELECT app.local_date(b, p.occurred_at) FROM payments p WHERE p.id = (r->>'record_id')::uuid)
      WHEN 'expenses' THEN (SELECT e.incurred_on FROM expenses e WHERE e.id = (r->>'record_id')::uuid)
    END
    -- A plain date column, named by `how`.
    ELSE (r->>how)::date
  END
$$;
REVOKE ALL ON FUNCTION app.books_date(uuid, text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.books_date(uuid, text, jsonb) TO ledger_app;

-- Refuses a new row, or a real change to a row, dated in the locked period.
-- A save that changes nothing (a feed sending the same record again) passes.
CREATE FUNCTION app.refuse_locked() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  through date;
  n jsonb := to_jsonb(NEW);
  o jsonb;
  d date;
BEGIN
  SELECT locked_through INTO through FROM businesses WHERE id = NEW.business_id;
  IF through IS NULL THEN RETURN NEW; END IF;
  IF TG_OP = 'UPDATE' THEN
    o := to_jsonb(OLD);
    IF (o - 'updated_at') = (n - 'updated_at') THEN RETURN NEW; END IF;
    d := app.books_date(NEW.business_id, TG_ARGV[0], o);
  END IF;
  d := least(d, app.books_date(NEW.business_id, TG_ARGV[0], n));
  IF d IS NOT NULL AND d <= through THEN
    RAISE EXCEPTION 'The books are locked through %. To add or change anything dated on or before then, an owner can unlock them under Export.',
      to_char(through, 'FMMon FMDD, YYYY') USING ERRCODE = 'BK001';
  END IF;
  RETURN NEW;
END $$;

DO $$
DECLARE t record;
BEGIN
  FOR t IN SELECT * FROM (VALUES
    ('payments', 'occurred_at'), ('refunds', 'occurred_at'), ('fees', 'occurred_at'), ('package_redemptions', 'occurred_at'),
    ('payment_lines', 'payment'), ('payment_tenders', 'payment'), ('refund_lines', 'refund'),
    ('expenses', 'incurred_on'), ('expense_lines', 'expense'),
    ('payouts', 'arrival_on'), ('liability_adjustments', 'occurred_on'), ('mileage_trips', 'trip_date'),
    ('overrides', 'override')
  ) AS x(tbl, how) LOOP
    EXECUTE format('CREATE TRIGGER books_lock BEFORE INSERT OR UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION app.refuse_locked(%L)', t.tbl, t.how);
  END LOOP;
END $$;

-- Only a day that has ended can be locked: locking today or later would
-- stop the front desk from recording anything.
CREATE FUNCTION app.check_books_lock() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.locked_through IS NOT NULL AND NEW.locked_through IS DISTINCT FROM OLD.locked_through
     AND NEW.locked_through >= app.local_date(NEW.id, now()) THEN
    RAISE EXCEPTION 'The books can only be locked through a day that has ended' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER books_lock_day BEFORE UPDATE OF locked_through ON businesses FOR EACH ROW EXECUTE FUNCTION app.check_books_lock();
