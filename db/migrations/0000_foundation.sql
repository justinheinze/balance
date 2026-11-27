-- 0000_foundation
-- Tenancy, people, roles, tax-treatment toggles, request context helpers and the audit log.
-- Every later migration builds on the helpers defined here.

CREATE EXTENSION IF NOT EXISTS citext;

-- ---------------------------------------------------------------------------
-- Database roles
-- ledger_app: the role the Next.js app uses. It does NOT own any table, so
-- row-level security always applies to it. A login role created in the Neon
-- console is granted this role (see db/README.md).
-- ---------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ledger_app') THEN
    CREATE ROLE ledger_app NOLOGIN NOBYPASSRLS;
  END IF;
END $$;

CREATE SCHEMA app;     -- helper functions, not tables
CREATE SCHEMA auth;    -- sign-in tables (global, not per business)
GRANT USAGE ON SCHEMA app, auth, public TO ledger_app;

-- ---------------------------------------------------------------------------
-- Request context. The app runs every request inside a transaction that starts:
--   SELECT set_config('app.user_id', '<uuid>', true),
--          set_config('app.business_id', '<uuid>', true);
-- The `true` makes both settings vanish at the end of the transaction, so a
-- pooled connection can never leak one tenant's context into another request.
-- ---------------------------------------------------------------------------
CREATE FUNCTION app.current_user_id() RETURNS uuid
LANGUAGE sql STABLE AS $$
  SELECT nullif(current_setting('app.user_id', true), '')::uuid
$$;

CREATE FUNCTION app.current_business_id() RETURNS uuid
LANGUAGE sql STABLE AS $$
  SELECT nullif(current_setting('app.business_id', true), '')::uuid
$$;

-- ---------------------------------------------------------------------------
-- Auth (Auth.js email magic link via Resend). Users are global because one
-- person, such as an accountant, can belong to several businesses. These
-- tables hold no financial data; access is limited by grants, not RLS.
-- ---------------------------------------------------------------------------
CREATE TABLE auth.users (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email          citext NOT NULL UNIQUE,
  name           text,
  email_verified timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE auth.verification_tokens (
  identifier text NOT NULL,
  token      text NOT NULL,
  expires    timestamptz NOT NULL,
  PRIMARY KEY (identifier, token)
);

GRANT SELECT, INSERT, UPDATE ON auth.users TO ledger_app;
GRANT SELECT, INSERT, DELETE ON auth.verification_tokens TO ledger_app;

-- Reporting periods use the business's IANA time zone, e.g. America/Chicago.
CREATE FUNCTION app.is_valid_time_zone(tz text) RETURNS boolean
LANGUAGE sql IMMUTABLE AS $$
  SELECT EXISTS (SELECT 1 FROM pg_timezone_names WHERE name = tz)
$$;

-- ---------------------------------------------------------------------------
-- Businesses (tenants)
-- ---------------------------------------------------------------------------
CREATE TYPE entity_type AS ENUM
  ('sole_proprietor', 'single_member_llc', 'partnership', 's_corp', 'c_corp', 'other');

CREATE TABLE businesses (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name                     text NOT NULL,
  entity_type              entity_type NOT NULL DEFAULT 'other',
  time_zone                text NOT NULL DEFAULT 'America/Chicago'
                           CHECK (app.is_valid_time_zone(time_zone)),
  currency                 char(3) NOT NULL DEFAULT 'USD' CHECK (currency ~ '^[A-Z]{3}$'),
  fiscal_year_start_month  smallint NOT NULL DEFAULT 1 CHECK (fiscal_year_start_month BETWEEN 1 AND 12),
  created_at               timestamptz NOT NULL DEFAULT now(),
  -- Lets money tables reference (business_id, currency) so every amount is
  -- in the business's own currency for now.
  UNIQUE (id, currency)
);

-- ---------------------------------------------------------------------------
-- Memberships and roles
-- ---------------------------------------------------------------------------
CREATE TYPE membership_role AS ENUM ('owner', 'bookkeeper', 'staff', 'accountant');

CREATE TABLE memberships (
  id          uuid NOT NULL DEFAULT gen_random_uuid() UNIQUE,
  business_id uuid NOT NULL REFERENCES businesses(id),
  user_id     uuid NOT NULL REFERENCES auth.users(id),
  role        membership_role NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  revoked_at  timestamptz,
  PRIMARY KEY (business_id, user_id)
);

-- True when the current user has an active membership in the business with
-- one of the given roles AND that business is the one selected for this
-- request. SECURITY DEFINER so it can read memberships without recursing
-- through the memberships RLS policy.
CREATE FUNCTION app.has_role(target_business uuid, allowed membership_role[])
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT target_business = app.current_business_id()
     AND EXISTS (
       SELECT 1 FROM memberships m
        WHERE m.business_id = target_business
          AND m.user_id = app.current_user_id()
          AND m.revoked_at IS NULL
          AND m.role = ANY (allowed)
     )
$$;

-- Shorthand role sets used by policies.
CREATE FUNCTION app.can_read(b uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT app.has_role(b, '{owner,bookkeeper,accountant}')
$$;
CREATE FUNCTION app.can_write(b uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT app.has_role(b, '{owner,bookkeeper}')
$$;
CREATE FUNCTION app.is_owner(b uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT app.has_role(b, '{owner}')
$$;
-- Can enter new records: everyone except the read-only accountant.
CREATE FUNCTION app.can_enter(b uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT app.has_role(b, '{owner,bookkeeper,staff}')
$$;
CREATE FUNCTION app.is_member(b uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT app.has_role(b, '{owner,bookkeeper,staff,accountant}')
$$;

-- Signing in: list the businesses the user may pick from, before any
-- business is selected.
CREATE FUNCTION app.my_businesses()
RETURNS TABLE (business_id uuid, name text, role membership_role)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT b.id, b.name, m.role
    FROM memberships m JOIN businesses b ON b.id = m.business_id
   WHERE m.user_id = app.current_user_id() AND m.revoked_at IS NULL
$$;

ALTER TABLE businesses  ENABLE ROW LEVEL SECURITY;
ALTER TABLE memberships ENABLE ROW LEVEL SECURITY;

CREATE POLICY businesses_select ON businesses FOR SELECT USING (app.is_member(id));
CREATE POLICY businesses_update ON businesses FOR UPDATE USING (app.is_owner(id));

CREATE POLICY memberships_select ON memberships FOR SELECT
  USING (app.is_owner(business_id) OR (user_id = app.current_user_id() AND app.is_member(business_id)));
CREATE POLICY memberships_insert ON memberships FOR INSERT WITH CHECK (app.is_owner(business_id));
CREATE POLICY memberships_update ON memberships FOR UPDATE USING (app.is_owner(business_id));

GRANT SELECT, UPDATE ON businesses TO ledger_app;
GRANT SELECT, INSERT, UPDATE ON memberships TO ledger_app;
-- Creating a business (onboarding) happens through a function in a later
-- step, so ledger_app gets no INSERT on businesses.

-- ---------------------------------------------------------------------------
-- Tax-treatment settings: the open questions for the tax preparer, stored as
-- per-business toggles. Defaults are placeholders, not decisions; reports
-- read these and the UI marks any setting the preparer has not confirmed.
-- ---------------------------------------------------------------------------
CREATE TYPE accounting_basis AS ENUM ('cash', 'accrual');
CREATE TYPE revenue_presentation AS ENUM ('gross_with_fee_expense', 'net_of_fees');

CREATE TABLE business_tax_settings (
  business_id                  uuid PRIMARY KEY REFERENCES businesses(id),
  accounting_basis             accounting_basis NOT NULL DEFAULT 'cash',
  tips_in_gross_receipts       boolean NOT NULL DEFAULT false,
  revenue_presentation         revenue_presentation NOT NULL DEFAULT 'gross_with_fee_expense',
  sales_tax_in_gross_receipts  boolean NOT NULL DEFAULT false,
  apply_business_use_pct       boolean NOT NULL DEFAULT true,
  -- Optional prefill for the payment form only; never applied automatically.
  sales_tax_prefill_rate_bps   integer CHECK (sales_tax_prefill_rate_bps BETWEEN 0 AND 10000),
  -- Which settings the preparer has confirmed, e.g. {"accounting_basis": "2027-01-15"}.
  confirmed_by_preparer        jsonb NOT NULL DEFAULT '{}',
  updated_at                   timestamptz NOT NULL DEFAULT now(),
  updated_by                   uuid REFERENCES auth.users(id)
);

ALTER TABLE business_tax_settings ENABLE ROW LEVEL SECURITY;
CREATE POLICY tax_settings_select ON business_tax_settings FOR SELECT USING (app.is_member(business_id));
CREATE POLICY tax_settings_update ON business_tax_settings FOR UPDATE USING (app.is_owner(business_id));
GRANT SELECT, UPDATE ON business_tax_settings TO ledger_app;

-- ---------------------------------------------------------------------------
-- Audit log. Written only by the trigger below (SECURITY DEFINER), so the app
-- cannot skip it, edit it or delete from it.
-- ---------------------------------------------------------------------------
CREATE TABLE audit_log (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  business_id   uuid NOT NULL REFERENCES businesses(id),
  actor_user_id uuid,
  action        text NOT NULL CHECK (action IN ('insert', 'update')),
  table_name    text NOT NULL,
  record_id     uuid NOT NULL,
  before        jsonb,
  after         jsonb,
  at            timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_log_record ON audit_log (business_id, table_name, record_id);

ALTER TABLE audit_log ENABLE ROW LEVEL SECURITY;
CREATE POLICY audit_log_select ON audit_log FOR SELECT
  USING (app.has_role(business_id, '{owner,accountant}'));
GRANT SELECT ON audit_log TO ledger_app;

CREATE FUNCTION app.audit() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Financial records are voided, not deleted (%).', TG_TABLE_NAME;
  END IF;
  -- Most tables have id + business_id; businesses itself has only id, and
  -- business_tax_settings only business_id.
  INSERT INTO audit_log (business_id, actor_user_id, action, table_name, record_id, before, after)
  VALUES (coalesce(to_jsonb(NEW)->>'business_id', to_jsonb(NEW)->>'id')::uuid,
          app.current_user_id(), lower(TG_OP), TG_TABLE_NAME,
          coalesce(to_jsonb(NEW)->>'id', to_jsonb(NEW)->>'business_id')::uuid,
          CASE WHEN TG_OP = 'UPDATE' THEN to_jsonb(OLD) END, to_jsonb(NEW));
  RETURN NEW;
END $$;

-- Attach auditing + no-delete to a table. Used by every financial table.
CREATE FUNCTION app.audit_table(t regclass) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE format('CREATE TRIGGER audit AFTER INSERT OR UPDATE ON %s FOR EACH ROW EXECUTE FUNCTION app.audit()', t);
  EXECUTE format('CREATE TRIGGER no_delete BEFORE DELETE ON %s FOR EACH ROW EXECUTE FUNCTION app.audit()', t);
END $$;

-- Keeps updated_at honest.
CREATE FUNCTION app.touch() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN NEW.updated_at := now(); RETURN NEW; END $$;

SELECT app.audit_table('businesses');
SELECT app.audit_table('business_tax_settings');
SELECT app.audit_table('memberships');  -- role changes are revoked, not deleted
