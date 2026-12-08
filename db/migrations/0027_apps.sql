-- 0027_apps
-- One business, several apps: a profit and loss for each.
--
--   1. apps: the business's apps (or other products it reports on apart).
--   2. app_products: which app each product a source sells belongs to, keyed
--      by the source and its product id. Adapters name the product on each
--      sale; the first sale of a product makes an app of the same name (or
--      joins the app that already has that name). The owner can move a
--      product to another app, which moves its sales with it.
--   3. payments.product_key: the product a sale was for, as its source names
--      it. The app is read through app_products, never stored on the sale, so
--      moving a product can't leave sales behind.
--   4. expenses.app_id: an expense the owner tied to one app. Untagged
--      expenses are shared.
-- No platform names appear here.

CREATE TABLE apps (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id),
  name        text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 80),
  created_by  uuid REFERENCES auth.users(id) DEFAULT app.current_user_id(),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  archived_at timestamptz,
  UNIQUE (business_id, id)
);
CREATE UNIQUE INDEX apps_name ON apps (business_id, lower(btrim(name)));
CREATE TRIGGER touch BEFORE UPDATE ON apps FOR EACH ROW EXECUTE FUNCTION app.touch();
ALTER TABLE apps ENABLE ROW LEVEL SECURITY;
CREATE POLICY apps_select ON apps FOR SELECT USING (app.can_read(business_id));
-- Sales arrive from imports, which anyone who can enter payments may run.
CREATE POLICY apps_insert ON apps FOR INSERT WITH CHECK (app.can_enter(business_id));
CREATE POLICY apps_update ON apps FOR UPDATE USING (app.can_write(business_id));
GRANT SELECT, INSERT ON apps TO ledger_app;
GRANT UPDATE (name, archived_at) ON apps TO ledger_app;
SELECT app.audit_table('apps');

CREATE TABLE app_products (
  business_id uuid NOT NULL REFERENCES businesses(id),
  source      text NOT NULL,
  product_key text NOT NULL CHECK (length(product_key) BETWEEN 1 AND 200),
  title       text NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  app_id      uuid NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (business_id, source, product_key),
  FOREIGN KEY (business_id, app_id) REFERENCES apps (business_id, id)
);
CREATE INDEX app_products_app ON app_products (app_id);
CREATE TRIGGER touch BEFORE UPDATE ON app_products FOR EACH ROW EXECUTE FUNCTION app.touch();
ALTER TABLE app_products ENABLE ROW LEVEL SECURITY;
CREATE POLICY app_products_select ON app_products FOR SELECT USING (app.can_read(business_id));
CREATE POLICY app_products_insert ON app_products FOR INSERT WITH CHECK (app.can_enter(business_id));
CREATE POLICY app_products_update ON app_products FOR UPDATE USING (app.can_write(business_id));
GRANT SELECT, INSERT ON app_products TO ledger_app;
GRANT UPDATE (title, app_id) ON app_products TO ledger_app;
SELECT app.audit_table('app_products');

ALTER TABLE payments ADD COLUMN product_key text CHECK (length(product_key) BETWEEN 1 AND 200);
CREATE INDEX payments_product ON payments (business_id, source, product_key) WHERE product_key IS NOT NULL;

ALTER TABLE expenses ADD COLUMN app_id uuid;
ALTER TABLE expenses ADD CONSTRAINT expenses_app FOREIGN KEY (business_id, app_id) REFERENCES apps (business_id, id);
CREATE INDEX expenses_app ON expenses (app_id) WHERE app_id IS NOT NULL;
