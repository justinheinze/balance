-- 0039_items
-- Items a business buys or makes to sell, and what each one cost, so cost of
-- goods sold comes off when an item sells and the year's inventory figures
-- (start, purchases, end) can be given to the preparer.
--
--   1. item_lots: things bought together for one price (a bag of clothes, a
--      box of books). The app splits the price over the lot's items when
--      they're listed, evenly or by weights the owner sets, and writes each
--      item's own cost. The lot keeps the total for reference.
--   2. items: one thing to sell. Cost and the day it was bought or made. It
--      leaves the inventory once, on left_on, as sold, kept for personal use,
--      donated, or lost or damaged. A sold item names the payment it sold in.
--      A personal item is the owner's own thing sold on the same account: it
--      was never inventory and has no cost on the books.
--   3. payments.personal: a sale of the owner's own things. It stays off the
--      profit and loss and is listed for the preparer, since it can still
--      appear on a 1099-K.
--
-- Nothing here is a tax decision: the report shows the figures; the method
-- is the preparer's (see the inventory_method preparer question).
-- No platform names appear here.

CREATE TYPE item_status AS ENUM ('in_stock', 'sold', 'kept', 'donated', 'lost');

CREATE TABLE item_lots (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id   uuid NOT NULL REFERENCES businesses(id),
  name          text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  total_minor   bigint NOT NULL CHECK (total_minor >= 0),
  acquired_on   date NOT NULL,
  -- The expense that paid for it, when recorded as one.
  expense_id    uuid,
  created_by    uuid NOT NULL REFERENCES auth.users(id) DEFAULT app.current_user_id(),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  voided_at     timestamptz,
  UNIQUE (business_id, id),
  FOREIGN KEY (business_id, expense_id) REFERENCES expenses (business_id, id)
);
CREATE TRIGGER touch BEFORE UPDATE ON item_lots FOR EACH ROW EXECUTE FUNCTION app.touch();

CREATE TABLE items (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id   uuid NOT NULL REFERENCES businesses(id),
  name          text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 200),
  -- The seller's own code or the marketplace's listing id, used to match sales.
  sku           text CHECK (length(btrim(sku)) BETWEEN 1 AND 80),
  lot_id        uuid,
  expense_id    uuid,
  cost_minor    bigint NOT NULL DEFAULT 0 CHECK (cost_minor >= 0),
  acquired_on   date NOT NULL,
  -- Where it came from, in the owner's words ("estate sale", "made it").
  source        text CHECK (length(source) <= 120),
  status        item_status NOT NULL DEFAULT 'in_stock',
  left_on       date,
  sold_payment_id uuid,
  personal      boolean NOT NULL DEFAULT false,
  note          text CHECK (length(note) <= 500),
  created_by    uuid NOT NULL REFERENCES auth.users(id) DEFAULT app.current_user_id(),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  voided_at     timestamptz,
  UNIQUE (business_id, id),
  FOREIGN KEY (business_id, lot_id) REFERENCES item_lots (business_id, id),
  FOREIGN KEY (business_id, expense_id) REFERENCES expenses (business_id, id),
  FOREIGN KEY (business_id, sold_payment_id) REFERENCES payments (business_id, id),
  -- In stock has no leaving date; everything else has one, on or after it came in.
  CHECK ((status = 'in_stock') = (left_on IS NULL)),
  CHECK (left_on IS NULL OR left_on >= acquired_on),
  -- Only a sold item names a sale.
  CHECK (sold_payment_id IS NULL OR status = 'sold'),
  -- The owner's own things have no cost on the books.
  CHECK (NOT personal OR cost_minor = 0)
);
CREATE UNIQUE INDEX items_sku ON items (business_id, lower(sku)) WHERE sku IS NOT NULL AND voided_at IS NULL;
CREATE INDEX items_business_status ON items (business_id, status) WHERE voided_at IS NULL;
CREATE INDEX items_sold_payment ON items (sold_payment_id) WHERE sold_payment_id IS NOT NULL;
CREATE TRIGGER touch BEFORE UPDATE ON items FOR EACH ROW EXECUTE FUNCTION app.touch();

-- One item per sale line is the usual case, but a bundle sells several, so
-- the link lives on the item.

ALTER TABLE item_lots ENABLE ROW LEVEL SECURITY;
CREATE POLICY item_lots_select ON item_lots FOR SELECT USING (app.is_member(business_id));
CREATE POLICY item_lots_insert ON item_lots FOR INSERT WITH CHECK (app.can_write(business_id));
CREATE POLICY item_lots_update ON item_lots FOR UPDATE USING (app.can_write(business_id));
GRANT SELECT, INSERT, UPDATE ON item_lots TO ledger_app;
SELECT app.audit_table('item_lots');

ALTER TABLE items ENABLE ROW LEVEL SECURITY;
CREATE POLICY items_select ON items FOR SELECT USING (app.is_member(business_id));
CREATE POLICY items_insert ON items FOR INSERT WITH CHECK (app.can_write(business_id));
CREATE POLICY items_update ON items FOR UPDATE USING (app.can_write(business_id));
GRANT SELECT, INSERT, UPDATE ON items TO ledger_app;
SELECT app.audit_table('items');

-- Closed years stay closed. An item bought in a locked year can still sell
-- now, but what a locked year's figures read from can't change: adding or
-- voiding an item that came in by then, changing its cost or date, or moving
-- a leaving date that is on or before the lock.
CREATE FUNCTION app.refuse_locked_item() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  through date;
  hit boolean := false;
BEGIN
  SELECT locked_through INTO through FROM businesses WHERE id = NEW.business_id;
  IF through IS NULL THEN RETURN NEW; END IF;
  IF TG_OP = 'INSERT' THEN
    hit := NEW.acquired_on <= through OR NEW.left_on <= through;
  ELSE
    hit := (least(OLD.acquired_on, NEW.acquired_on) <= through
             AND (OLD.acquired_on, OLD.cost_minor, OLD.personal, OLD.voided_at IS NULL)
                 IS DISTINCT FROM (NEW.acquired_on, NEW.cost_minor, NEW.personal, NEW.voided_at IS NULL))
        OR (OLD.left_on IS DISTINCT FROM NEW.left_on AND least(OLD.left_on, NEW.left_on) <= through)
        OR (OLD.left_on <= through AND (OLD.status, OLD.sold_payment_id) IS DISTINCT FROM (NEW.status, NEW.sold_payment_id));
  END IF;
  IF coalesce(hit, false) THEN
    RAISE EXCEPTION 'The books are locked through %. To add or change anything dated on or before then, an owner can unlock them under Export.',
      to_char(through, 'FMMon FMDD, YYYY') USING ERRCODE = 'BK001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER books_lock BEFORE INSERT OR UPDATE ON items FOR EACH ROW EXECUTE FUNCTION app.refuse_locked_item();

ALTER TABLE payments ADD COLUMN personal boolean NOT NULL DEFAULT false;
