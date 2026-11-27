-- 0005_rules_overrides
-- User edits that survive re-imports (overrides), auto-categorizing rules,
-- and the "effective" views that the UI and reports read.

-- ---------------------------------------------------------------------------
-- Overrides. A re-import rewrites the canonical row from the source, but
-- never touches this table, so the user's edit always wins.
-- Only the (table, field) pairs listed in the CHECK can be overridden.
-- At most one active override per record and field; editing again
-- supersedes the previous one, and superseding without a replacement
-- reverts to the source value. History is kept.
-- ---------------------------------------------------------------------------
CREATE TABLE overrides (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id    uuid NOT NULL REFERENCES businesses(id),
  record_table   text NOT NULL,
  record_id      uuid NOT NULL,
  field          text NOT NULL,
  value          jsonb NOT NULL,
  created_by     uuid NOT NULL REFERENCES auth.users(id) DEFAULT app.current_user_id(),
  created_at     timestamptz NOT NULL DEFAULT now(),
  superseded_at  timestamptz,
  superseded_by  uuid REFERENCES auth.users(id),
  UNIQUE (business_id, id),
  CHECK ((record_table, field) IN (
    ('payments',      'party_id'),
    ('payment_lines', 'category_id'),
    ('payment_lines', 'practitioner_party_id'),
    ('fees',          'category_id'),
    ('expenses',      'vendor_party_id'),
    ('expenses',      'lines'),          -- replace the split entirely
    ('expense_lines', 'category_id'),
    ('expense_lines', 'business_use_bps')
  ))
);
CREATE UNIQUE INDEX overrides_one_active
  ON overrides (business_id, record_table, record_id, field) WHERE superseded_at IS NULL;

-- Checks that the override value is the right shape and that any id in it
-- belongs to the same business. Values are JSON so one table serves every
-- field; this trigger is what keeps them honest.
CREATE FUNCTION app.validate_override() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  target_ok boolean;
  total bigint;
  expected bigint;
  line jsonb;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF (to_jsonb(NEW) - 'superseded_at' - 'superseded_by') IS DISTINCT FROM
       (to_jsonb(OLD) - 'superseded_at' - 'superseded_by') OR OLD.superseded_at IS NOT NULL THEN
      RAISE EXCEPTION 'Overrides are immutable; supersede and add a new one';
    END IF;
    RETURN NEW;
  END IF;

  -- The record being overridden must exist in this business.
  EXECUTE format('SELECT EXISTS (SELECT 1 FROM %I WHERE id = $1 AND business_id = $2)', NEW.record_table)
    INTO target_ok USING NEW.record_id, NEW.business_id;
  IF NOT target_ok THEN
    RAISE EXCEPTION 'Override target %.% not found in this business', NEW.record_table, NEW.record_id;
  END IF;

  IF NEW.field = 'category_id' THEN
    IF NOT EXISTS (SELECT 1 FROM categories WHERE id = (NEW.value #>> '{}')::uuid
                    AND business_id = NEW.business_id AND archived_at IS NULL) THEN
      RAISE EXCEPTION 'Override category not found in this business';
    END IF;
  ELSIF NEW.field IN ('party_id', 'practitioner_party_id', 'vendor_party_id') THEN
    IF NOT EXISTS (SELECT 1 FROM parties WHERE id = (NEW.value #>> '{}')::uuid
                    AND business_id = NEW.business_id AND voided_at IS NULL) THEN
      RAISE EXCEPTION 'Override party not found in this business';
    END IF;
  ELSIF NEW.field = 'business_use_bps' THEN
    IF jsonb_typeof(NEW.value) <> 'number' OR (NEW.value::text)::int NOT BETWEEN 0 AND 10000 THEN
      RAISE EXCEPTION 'business_use_bps must be 0..10000';
    END IF;
  ELSIF NEW.field = 'lines' THEN
    -- [{"line_key": "a", "category_id": "...", "amount_minor": 1200, "business_use_bps": 10000}, ...]
    IF jsonb_typeof(NEW.value) <> 'array' OR jsonb_array_length(NEW.value) = 0 THEN
      RAISE EXCEPTION 'lines override must be a non-empty array';
    END IF;
    total := 0;
    FOR line IN SELECT * FROM jsonb_array_elements(NEW.value) LOOP
      IF (line->>'amount_minor')::bigint <= 0 THEN RAISE EXCEPTION 'split amounts must be positive'; END IF;
      IF NOT EXISTS (SELECT 1 FROM categories WHERE id = (line->>'category_id')::uuid
                      AND business_id = NEW.business_id) THEN
        RAISE EXCEPTION 'split category not found in this business';
      END IF;
      IF coalesce((line->>'business_use_bps')::int, 10000) NOT BETWEEN 0 AND 10000 THEN
        RAISE EXCEPTION 'business_use_bps must be 0..10000';
      END IF;
      total := total + (line->>'amount_minor')::bigint;
    END LOOP;
    SELECT amount_minor INTO expected FROM expenses WHERE id = NEW.record_id;
    IF total <> expected THEN
      RAISE EXCEPTION 'Split totals % but expense is %', total, expected;
    END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER validate BEFORE INSERT OR UPDATE ON overrides
  FOR EACH ROW EXECUTE FUNCTION app.validate_override();

-- Active override value for a record and field, or null.
CREATE FUNCTION app.override_value(t text, rid uuid, f text) RETURNS jsonb
LANGUAGE sql STABLE AS $$
  SELECT value FROM overrides
   WHERE record_table = t AND record_id = rid AND field = f AND superseded_at IS NULL
$$;

-- ---------------------------------------------------------------------------
-- Categorization rules (applied by the review inbox in Phase 2).
-- conditions is validated by the shared schema library, e.g.
--   {"applies_to": "bank_transaction", "description_contains": "LINEN"}
-- ---------------------------------------------------------------------------
CREATE TABLE categorization_rules (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id  uuid NOT NULL REFERENCES businesses(id),
  name         text NOT NULL,
  priority     integer NOT NULL DEFAULT 100,
  conditions   jsonb NOT NULL,
  category_id  uuid NOT NULL,
  active       boolean NOT NULL DEFAULT true,
  created_by   uuid REFERENCES auth.users(id) DEFAULT app.current_user_id(),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, id),
  FOREIGN KEY (business_id, category_id) REFERENCES categories (business_id, id)
);
CREATE TRIGGER touch BEFORE UPDATE ON categorization_rules FOR EACH ROW EXECUTE FUNCTION app.touch();

-- ---------------------------------------------------------------------------
-- Effective views: canonical rows with active overrides applied and voided
-- rows removed. security_invoker makes each view run with the caller's RLS.
-- ---------------------------------------------------------------------------
CREATE VIEW effective_payment_lines WITH (security_invoker = true) AS
SELECT pl.id, pl.business_id, pl.payment_id, pl.line_key, pl.kind, pl.amount_minor,
       pl.quantity, pl.catalog_item_id,
       coalesce((app.override_value('payment_lines', pl.id, 'practitioner_party_id') #>> '{}')::uuid,
                pl.practitioner_party_id) AS practitioner_party_id,
       coalesce((app.override_value('payment_lines', pl.id, 'category_id') #>> '{}')::uuid,
                pl.category_id) AS category_id,
       p.occurred_at, p.status
  FROM payment_lines pl
  JOIN payments p ON p.id = pl.payment_id
 WHERE pl.voided_at IS NULL AND p.voided_at IS NULL;

CREATE VIEW effective_expense_lines WITH (security_invoker = true) AS
-- Expenses without a split override: their own lines, with per-line overrides.
SELECT el.id, el.business_id, el.expense_id, el.line_key, el.amount_minor,
       coalesce((app.override_value('expense_lines', el.id, 'category_id') #>> '{}')::uuid,
                el.category_id) AS category_id,
       coalesce((app.override_value('expense_lines', el.id, 'business_use_bps') #>> '{}')::int,
                el.business_use_bps) AS business_use_bps,
       e.incurred_on, false AS from_split_override
  FROM expense_lines el
  JOIN expenses e ON e.id = el.expense_id
 WHERE el.voided_at IS NULL AND e.voided_at IS NULL
   AND app.override_value('expenses', e.id, 'lines') IS NULL
UNION ALL
-- Expenses the user re-split: the override's lines replace the source lines.
SELECT NULL::uuid, e.business_id, e.id, s.line_key, s.amount_minor, s.category_id,
       coalesce(s.business_use_bps, 10000), e.incurred_on, true
  FROM expenses e
  CROSS JOIN LATERAL jsonb_to_recordset(app.override_value('expenses', e.id, 'lines'))
       AS s(line_key text, category_id uuid, amount_minor bigint, business_use_bps int)
 WHERE e.voided_at IS NULL;

CREATE VIEW effective_fees WITH (security_invoker = true) AS
SELECT f.id, f.business_id, f.occurred_at, f.payment_id, f.payout_id, f.amount_minor,
       coalesce((app.override_value('fees', f.id, 'category_id') #>> '{}')::uuid,
                f.category_id) AS category_id
  FROM fees f
 WHERE f.voided_at IS NULL;

-- ---------------------------------------------------------------------------
-- RLS
-- ---------------------------------------------------------------------------
ALTER TABLE overrides            ENABLE ROW LEVEL SECURITY;
ALTER TABLE categorization_rules ENABLE ROW LEVEL SECURITY;

CREATE POLICY overrides_select ON overrides FOR SELECT USING (app.can_read(business_id));
CREATE POLICY overrides_insert ON overrides FOR INSERT
  WITH CHECK (app.can_write(business_id) AND created_by = app.current_user_id());
CREATE POLICY overrides_update ON overrides FOR UPDATE USING (app.can_write(business_id));

CREATE POLICY rules_select ON categorization_rules FOR SELECT USING (app.can_read(business_id));
CREATE POLICY rules_insert ON categorization_rules FOR INSERT WITH CHECK (app.can_write(business_id));
CREATE POLICY rules_update ON categorization_rules FOR UPDATE USING (app.can_write(business_id));

GRANT SELECT, INSERT, UPDATE ON overrides, categorization_rules TO ledger_app;
GRANT SELECT ON effective_payment_lines, effective_expense_lines, effective_fees TO ledger_app;

SELECT app.audit_table('overrides');
SELECT app.audit_table('categorization_rules');
