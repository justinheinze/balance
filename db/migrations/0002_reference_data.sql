-- 0002_reference_data
-- Chart of accounts (categories), parties, catalog items and bank/card
-- accounts. Everything that payments and expenses point at.
--
-- Pattern used by every record that can come from a source:
--   source, external_id, raw_event_id       where it came from
--   UNIQUE (business_id, source, external_id)  no duplicates on re-import
--   created_by / voided_at / voided_by / void_reason   void, never delete
-- Composite foreign keys of the form (business_id, x_id) make it impossible
-- for a row in one business to point at a row in another.

-- ---------------------------------------------------------------------------
-- Categories (chart of accounts). Created by users, so no source columns.
-- tax_line_* is per-business data, so a sole proprietor and an S corp share
-- the schema. Seeded mappings are flagged as placeholders.
-- ---------------------------------------------------------------------------
CREATE TYPE category_type AS ENUM ('income', 'expense', 'asset', 'liability', 'equity');

CREATE TABLE categories (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id             uuid NOT NULL REFERENCES businesses(id),
  parent_id               uuid,
  name                    text NOT NULL,
  type                    category_type NOT NULL,
  -- false for things that are not income or expense: owner draws, transfers
  -- between own accounts, loan principal, sales tax remitted, tips held.
  on_pnl                  boolean NOT NULL,
  tax_line_code           text,
  tax_line_label          text,
  tax_line_is_placeholder boolean NOT NULL DEFAULT true,
  sort_order              integer NOT NULL DEFAULT 0,
  archived_at             timestamptz,
  created_at              timestamptz NOT NULL DEFAULT now(),
  updated_at              timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, id),
  UNIQUE (business_id, name),
  FOREIGN KEY (business_id, parent_id) REFERENCES categories (business_id, id),
  CHECK (NOT on_pnl OR type IN ('income', 'expense'))
);
CREATE TRIGGER touch BEFORE UPDATE ON categories FOR EACH ROW EXECUTE FUNCTION app.touch();

-- ---------------------------------------------------------------------------
-- Parties: clients, vendors, practitioners.
-- Deliberately no notes or free-text field: nothing that invites health,
-- intake or treatment information.
-- ---------------------------------------------------------------------------
CREATE TYPE party_type AS ENUM ('client', 'vendor', 'practitioner');

CREATE TABLE parties (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id         uuid NOT NULL REFERENCES businesses(id),
  type                party_type NOT NULL,
  display_name        text NOT NULL CHECK (length(display_name) BETWEEN 1 AND 120),
  email               citext,
  phone               text CHECK (phone ~ '^[0-9+(). -]{7,20}$'),
  -- Contractor paid by the business; feeds the 1099-NEC report in Phase 3.
  is_1099_contractor  boolean NOT NULL DEFAULT false,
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
  CHECK (NOT is_1099_contractor OR type IN ('vendor', 'practitioner'))
);
CREATE INDEX parties_name ON parties (business_id, type, display_name);
CREATE TRIGGER touch BEFORE UPDATE ON parties FOR EACH ROW EXECUTE FUNCTION app.touch();

-- ---------------------------------------------------------------------------
-- Catalog items: services and retail products.
-- `taxable` is a flag the owner sets per item; the app applies no tax rules.
-- ---------------------------------------------------------------------------
CREATE TYPE catalog_kind AS ENUM ('service', 'product', 'package', 'gift_card');

CREATE TABLE catalog_items (
  id                          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id                 uuid NOT NULL REFERENCES businesses(id),
  name                        text NOT NULL,
  kind                        catalog_kind NOT NULL,
  default_revenue_category_id uuid,
  default_price_minor         bigint CHECK (default_price_minor >= 0),
  taxable                     boolean NOT NULL DEFAULT false,
  source                      text NOT NULL,
  external_id                 text NOT NULL,
  raw_event_id                uuid NOT NULL,
  created_by                  uuid REFERENCES auth.users(id) DEFAULT app.current_user_id(),
  created_at                  timestamptz NOT NULL DEFAULT now(),
  updated_at                  timestamptz NOT NULL DEFAULT now(),
  voided_at                   timestamptz,
  voided_by                   uuid REFERENCES auth.users(id),
  void_reason                 text,
  UNIQUE (business_id, id),
  UNIQUE (business_id, source, external_id),
  FOREIGN KEY (business_id, raw_event_id) REFERENCES raw_events (business_id, id),
  FOREIGN KEY (business_id, default_revenue_category_id) REFERENCES categories (business_id, id)
);
CREATE TRIGGER touch BEFORE UPDATE ON catalog_items FOR EACH ROW EXECUTE FUNCTION app.touch();

-- ---------------------------------------------------------------------------
-- Accounts: bank, card, processor balance or cash drawer.
-- Nickname and last four digits only; the CHECK refuses anything longer.
-- ---------------------------------------------------------------------------
CREATE TYPE account_type AS ENUM
  ('checking', 'savings', 'credit_card', 'processor_balance', 'cash_drawer', 'other');

CREATE TABLE accounts (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id   uuid NOT NULL REFERENCES businesses(id),
  type          account_type NOT NULL,
  nickname      text NOT NULL CHECK (length(nickname) BETWEEN 1 AND 60 AND nickname !~ '[0-9]{5,}'),
  last_four     char(4) CHECK (last_four ~ '^[0-9]{4}$'),
  currency      char(3) NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  archived_at   timestamptz,
  UNIQUE (business_id, id),
  FOREIGN KEY (business_id, currency) REFERENCES businesses (id, currency)
);
CREATE TRIGGER touch BEFORE UPDATE ON accounts FOR EACH ROW EXECUTE FUNCTION app.touch();

-- ---------------------------------------------------------------------------
-- RLS
--   categories, accounts: everyone in the business reads (staff need
--     categories for the payment form); owner/bookkeeper write.
--   parties, catalog items: everyone reads; staff may add clients only.
-- No DELETE policy anywhere, and no DELETE grant.
-- ---------------------------------------------------------------------------
ALTER TABLE categories    ENABLE ROW LEVEL SECURITY;
ALTER TABLE parties       ENABLE ROW LEVEL SECURITY;
ALTER TABLE catalog_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE accounts      ENABLE ROW LEVEL SECURITY;

CREATE POLICY categories_select ON categories FOR SELECT USING (app.is_member(business_id));
CREATE POLICY categories_insert ON categories FOR INSERT WITH CHECK (app.can_write(business_id));
CREATE POLICY categories_update ON categories FOR UPDATE USING (app.can_write(business_id));

CREATE POLICY accounts_select ON accounts FOR SELECT USING (app.is_member(business_id));
CREATE POLICY accounts_insert ON accounts FOR INSERT WITH CHECK (app.can_write(business_id));
CREATE POLICY accounts_update ON accounts FOR UPDATE USING (app.can_write(business_id));

CREATE POLICY parties_select ON parties FOR SELECT USING (app.is_member(business_id));
CREATE POLICY parties_insert ON parties FOR INSERT
  WITH CHECK (app.can_write(business_id) OR (app.can_enter(business_id) AND type = 'client'));
CREATE POLICY parties_update ON parties FOR UPDATE USING (app.can_write(business_id));

CREATE POLICY catalog_select ON catalog_items FOR SELECT USING (app.is_member(business_id));
CREATE POLICY catalog_insert ON catalog_items FOR INSERT WITH CHECK (app.can_write(business_id));
CREATE POLICY catalog_update ON catalog_items FOR UPDATE USING (app.can_write(business_id));

GRANT SELECT, INSERT, UPDATE ON categories, parties, catalog_items, accounts TO ledger_app;

SELECT app.audit_table('categories');
SELECT app.audit_table('parties');
SELECT app.audit_table('catalog_items');
SELECT app.audit_table('accounts');
