-- 0035_invoices
-- Invoices and the money clients owe on them.
--
-- An invoice is a bill the business sends a client: numbered lines, an
-- optional sales tax, a due date. It starts as a draft (not numbered, not
-- counted, freely changed). Issuing it gives it the next number and fixes its
-- lines; to change an issued invoice, void it and issue a new one.
--
-- Money in against an invoice is an ordinary payment, linked to the invoice
-- through invoice_payments, so deposits, the bank and the cash-basis P&L see
-- it like any other payment. A payment pays one invoice; an invoice can have
-- several payments (a deposit, then the rest).
--
-- On an accrual basis the P&L counts an issued invoice on the day it was
-- issued and leaves the payments against it off (they settle what is owed);
-- a balance the owner writes off as never coming is listed then.
--
-- Clients open an invoice through a link with an unguessable key and no
-- sign-in. The two functions at the bottom are all that link can reach.

ALTER TABLE business_profiles ADD COLUMN sends_invoices boolean;
COMMENT ON COLUMN business_profiles.sends_invoices IS 'Onboarding: whether the business bills clients with invoices. Null = not asked or not sure.';

-- What every invoice of the business says besides its lines.
CREATE TABLE invoice_settings (
  business_id          uuid PRIMARY KEY REFERENCES businesses(id),
  -- Printed under the business name: address, phone, email, website.
  from_details         text CHECK (length(from_details) <= 500),
  -- How to pay: bank transfer details, who to make a check out to.
  payment_instructions text CHECK (length(payment_instructions) <= 1000),
  -- Where client replies go. Null = the replies go nowhere useful, so the screen asks for one.
  reply_to             citext CHECK (reply_to IS NULL OR reply_to ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  due_days             smallint NOT NULL DEFAULT 14 CHECK (due_days BETWEEN 0 AND 365),
  number_prefix        text NOT NULL DEFAULT 'INV-' CHECK (number_prefix ~ '^[A-Za-z0-9-]{0,10}$'),
  next_number          integer NOT NULL DEFAULT 1 CHECK (next_number BETWEEN 1 AND 99999999),
  created_by           uuid REFERENCES auth.users(id) DEFAULT app.current_user_id(),
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER touch BEFORE UPDATE ON invoice_settings FOR EACH ROW EXECUTE FUNCTION app.touch();

CREATE TABLE invoices (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id        uuid NOT NULL REFERENCES businesses(id),
  -- Null while a draft; set once, when issued.
  number             text CHECK (length(number) BETWEEN 1 AND 20),
  party_id           uuid NOT NULL,
  issued_on          date NOT NULL,
  due_on             date NOT NULL,
  currency           char(3) NOT NULL,
  -- The rate the taxable lines are taxed at. Null = no sales tax on this invoice.
  sales_tax_rate_id  uuid,
  subtotal_minor     bigint NOT NULL DEFAULT 0 CHECK (subtotal_minor >= 0),
  tax_minor          bigint NOT NULL DEFAULT 0 CHECK (tax_minor >= 0),
  total_minor        bigint NOT NULL DEFAULT 0,
  -- Shown to the client under the lines.
  note               text CHECK (length(note) <= 1000),
  -- The client's link: /i/<link_key>.
  link_key           text NOT NULL UNIQUE CHECK (link_key ~ '^[a-z0-9]{24,40}$'),
  issued_at          timestamptz,
  sent_at            timestamptz,
  sent_to            citext,
  reminded_at        timestamptz,
  viewed_at          timestamptz,
  -- What was still owed when the owner decided it won't be paid, and when.
  written_off_on     date,
  written_off_minor  bigint CHECK (written_off_minor > 0),
  write_off_note     text CHECK (length(write_off_note) <= 300),
  created_by         uuid REFERENCES auth.users(id) DEFAULT app.current_user_id(),
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  voided_at          timestamptz,
  voided_by          uuid REFERENCES auth.users(id),
  void_reason        text,
  UNIQUE (business_id, id),
  UNIQUE (business_id, number),
  FOREIGN KEY (business_id, party_id) REFERENCES parties (business_id, id),
  FOREIGN KEY (business_id, currency) REFERENCES businesses (id, currency),
  FOREIGN KEY (business_id, sales_tax_rate_id) REFERENCES sales_tax_rates (business_id, id),
  CHECK (due_on >= issued_on),
  CHECK (total_minor = subtotal_minor + tax_minor),
  CHECK ((number IS NULL) = (issued_at IS NULL)),
  CHECK (issued_at IS NOT NULL OR (sent_at IS NULL AND written_off_on IS NULL)),
  CHECK ((written_off_on IS NULL) = (written_off_minor IS NULL)),
  CHECK (issued_at IS NULL OR total_minor > 0)
);
CREATE INDEX invoices_by_party ON invoices (business_id, party_id);
CREATE INDEX invoices_open ON invoices (business_id, due_on) WHERE voided_at IS NULL AND issued_at IS NOT NULL AND written_off_on IS NULL;
CREATE TRIGGER touch BEFORE UPDATE ON invoices FOR EACH ROW EXECUTE FUNCTION app.touch();

CREATE TABLE invoice_lines (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id     uuid NOT NULL,
  invoice_id      uuid NOT NULL,
  position        smallint NOT NULL CHECK (position BETWEEN 1 AND 200),
  kind            payment_line_kind NOT NULL CHECK (kind IN ('service', 'product')),
  description     text NOT NULL CHECK (char_length(btrim(description)) BETWEEN 1 AND 300),
  -- Thousandths, so 1.5 hours is 1500.
  quantity_milli  integer NOT NULL DEFAULT 1000 CHECK (quantity_milli BETWEEN 1 AND 1000000000),
  unit_minor      bigint NOT NULL CHECK (unit_minor >= 0),
  amount_minor    bigint NOT NULL CHECK (amount_minor >= 0),
  category_id     uuid,
  taxable         boolean NOT NULL DEFAULT false,
  UNIQUE (business_id, id),
  UNIQUE (invoice_id, position),
  FOREIGN KEY (business_id, invoice_id) REFERENCES invoices (business_id, id),
  FOREIGN KEY (business_id, category_id) REFERENCES categories (business_id, id),
  CHECK (amount_minor = round(quantity_milli::numeric * unit_minor / 1000))
);
CREATE INDEX invoice_lines_invoice ON invoice_lines (invoice_id);

-- Which payment paid (part of) which invoice. The amount is the payment's
-- own, less anything refunded on it, so it's read from the payment.
CREATE TABLE invoice_payments (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id  uuid NOT NULL,
  invoice_id   uuid NOT NULL,
  payment_id   uuid NOT NULL,
  -- For a payment recorded from the invoice: how much of it went to each
  -- invoice line ({"<line id>": cents, "tax": cents}), so the next payment
  -- splits what's left. Null for a payment that came in from elsewhere.
  line_amounts jsonb,
  created_by   uuid REFERENCES auth.users(id) DEFAULT app.current_user_id(),
  created_at   timestamptz NOT NULL DEFAULT now(),
  voided_at    timestamptz,
  voided_by    uuid REFERENCES auth.users(id),
  UNIQUE (business_id, id),
  FOREIGN KEY (business_id, invoice_id) REFERENCES invoices (business_id, id),
  FOREIGN KEY (business_id, payment_id) REFERENCES payments (business_id, id)
);
CREATE UNIQUE INDEX invoice_payments_one_invoice ON invoice_payments (payment_id) WHERE voided_at IS NULL;
CREATE INDEX invoice_payments_invoice ON invoice_payments (invoice_id) WHERE voided_at IS NULL;

-- An issued invoice's lines, client, dates and amounts don't change: void it
-- and issue a new one. Sending, reminders, being viewed, a write-off and
-- voiding are what can still happen to it.
CREATE FUNCTION app.check_invoice_change() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE through date;
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.issued_at IS NOT NULL AND (
       NEW.number IS DISTINCT FROM OLD.number OR NEW.party_id <> OLD.party_id OR NEW.issued_on <> OLD.issued_on
    OR NEW.due_on <> OLD.due_on OR NEW.total_minor <> OLD.total_minor OR NEW.tax_minor <> OLD.tax_minor
    OR NEW.sales_tax_rate_id IS DISTINCT FROM OLD.sales_tax_rate_id OR NEW.issued_at IS DISTINCT FROM OLD.issued_at
    OR NEW.note IS DISTINCT FROM OLD.note) THEN
    RAISE EXCEPTION 'Invoice % is already issued. Void it and issue a new one to change it.', OLD.number;
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.voided_at IS NOT NULL AND (to_jsonb(NEW) - 'updated_at' - 'viewed_at') <> (to_jsonb(OLD) - 'updated_at' - 'viewed_at') THEN
    RAISE EXCEPTION 'Invoice is voided.';
  END IF;
  -- Locked books: on accrual an issued invoice counts on its issue date, and a
  -- write-off on its own date, so neither may land in a locked period.
  SELECT locked_through INTO through FROM businesses WHERE id = NEW.business_id;
  IF through IS NOT NULL THEN
    IF NEW.issued_at IS NOT NULL AND NEW.issued_on <= through
       AND (TG_OP = 'INSERT' OR OLD.issued_at IS NULL OR (NEW.voided_at IS NOT NULL AND OLD.voided_at IS NULL)) THEN
      RAISE EXCEPTION 'The books are locked through %. To add or change anything dated on or before then, an owner can unlock them under Export.',
        to_char(through, 'FMMon FMDD, YYYY') USING ERRCODE = 'BK001';
    END IF;
    IF NEW.written_off_on IS NOT NULL AND NEW.written_off_on <= through
       AND (TG_OP = 'INSERT' OR NEW.written_off_on IS DISTINCT FROM OLD.written_off_on OR NEW.written_off_minor IS DISTINCT FROM OLD.written_off_minor) THEN
      RAISE EXCEPTION 'The books are locked through %. To add or change anything dated on or before then, an owner can unlock them under Export.',
        to_char(through, 'FMMon FMDD, YYYY') USING ERRCODE = 'BK001';
    END IF;
    IF TG_OP = 'UPDATE' AND OLD.written_off_on IS NOT NULL AND OLD.written_off_on <= through
       AND NEW.written_off_on IS DISTINCT FROM OLD.written_off_on THEN
      RAISE EXCEPTION 'The books are locked through %. To add or change anything dated on or before then, an owner can unlock them under Export.',
        to_char(through, 'FMMon FMDD, YYYY') USING ERRCODE = 'BK001';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER check_change BEFORE INSERT OR UPDATE ON invoices FOR EACH ROW EXECUTE FUNCTION app.check_invoice_change();

CREATE FUNCTION app.check_invoice_line_change() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE inv invoices%ROWTYPE;
BEGIN
  -- Deleting a whole sample business (app.purge_demo_business).
  IF TG_OP = 'DELETE' AND nullif(current_setting('app.purging_business', true), '') = OLD.business_id::text THEN RETURN OLD; END IF;
  SELECT * INTO inv FROM invoices WHERE id = coalesce(NEW.invoice_id, OLD.invoice_id);
  IF inv.issued_at IS NOT NULL OR inv.voided_at IS NOT NULL THEN
    RAISE EXCEPTION 'Invoice % is already issued. Void it and issue a new one to change it.', inv.number;
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER check_change BEFORE INSERT OR UPDATE OR DELETE ON invoice_lines FOR EACH ROW EXECUTE FUNCTION app.check_invoice_line_change();

-- Lines add up to the invoice, checked at commit so they can be written in any order.
CREATE FUNCTION app.check_invoice_totals() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  iid uuid := coalesce(to_jsonb(NEW)->>'invoice_id', to_jsonb(OLD)->>'invoice_id', NEW.id::text)::uuid;
  inv invoices%ROWTYPE;
  sub bigint;
BEGIN
  SELECT * INTO inv FROM invoices WHERE id = iid;
  IF inv.id IS NULL THEN RETURN NULL; END IF;
  SELECT coalesce(sum(amount_minor), 0) INTO sub FROM invoice_lines WHERE invoice_id = iid;
  IF sub <> inv.subtotal_minor THEN
    RAISE EXCEPTION 'Invoice % lines total % but its subtotal is %', iid, sub, inv.subtotal_minor;
  END IF;
  IF inv.sales_tax_rate_id IS NULL AND inv.tax_minor <> 0 THEN
    RAISE EXCEPTION 'Invoice % has sales tax but no rate', iid;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER totals AFTER INSERT OR UPDATE ON invoices DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION app.check_invoice_totals();
CREATE CONSTRAINT TRIGGER totals AFTER INSERT OR UPDATE OR DELETE ON invoice_lines DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION app.check_invoice_totals();

-- A payment linked to an invoice: same client business, issued invoice, and
-- not more than the invoice still needs. Linking or unlinking a payment dated
-- in a locked period would move it on an accrual P&L, so that's refused too.
CREATE FUNCTION app.check_invoice_payment() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  inv invoices%ROWTYPE;
  p payments%ROWTYPE;
  paid bigint;
  through date;
BEGIN
  SELECT * INTO inv FROM invoices WHERE id = NEW.invoice_id;
  SELECT * INTO p FROM payments WHERE id = NEW.payment_id;
  IF TG_OP = 'UPDATE' AND (NEW.invoice_id <> OLD.invoice_id OR NEW.payment_id <> OLD.payment_id) THEN
    RAISE EXCEPTION 'Unlink the payment and link it again instead.';
  END IF;
  SELECT locked_through INTO through FROM businesses WHERE id = NEW.business_id;
  IF through IS NOT NULL AND app.local_date(NEW.business_id, p.occurred_at) <= through
     AND (TG_OP = 'INSERT' OR NEW.voided_at IS DISTINCT FROM OLD.voided_at) THEN
    RAISE EXCEPTION 'The books are locked through %. To add or change anything dated on or before then, an owner can unlock them under Export.',
      to_char(through, 'FMMon FMDD, YYYY') USING ERRCODE = 'BK001';
  END IF;
  IF TG_OP = 'UPDATE' THEN RETURN NEW; END IF;
  IF inv.issued_at IS NULL OR inv.voided_at IS NOT NULL THEN
    RAISE EXCEPTION 'Only an issued invoice can be paid.';
  END IF;
  IF p.voided_at IS NOT NULL OR p.status <> 'completed' THEN
    RAISE EXCEPTION 'That payment was voided or did not go through.';
  END IF;
  SELECT coalesce(sum(x.gross_minor - coalesce((SELECT sum(r.amount_minor) FROM refunds r WHERE r.payment_id = x.id AND r.voided_at IS NULL), 0)), 0)
    INTO paid
    FROM invoice_payments ip JOIN payments x ON x.id = ip.payment_id
   WHERE ip.invoice_id = NEW.invoice_id AND ip.voided_at IS NULL AND x.voided_at IS NULL AND ip.id <> NEW.id;
  IF paid + p.gross_minor - coalesce((SELECT sum(r.amount_minor) FROM refunds r WHERE r.payment_id = p.id AND r.voided_at IS NULL), 0)
     > inv.total_minor - coalesce(inv.written_off_minor, 0) THEN
    RAISE EXCEPTION 'That is more than invoice % still needs.', inv.number USING ERRCODE = 'IV001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER check_link BEFORE INSERT OR UPDATE ON invoice_payments FOR EACH ROW EXECUTE FUNCTION app.check_invoice_payment();

ALTER TABLE invoice_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE invoices         ENABLE ROW LEVEL SECURITY;
ALTER TABLE invoice_lines    ENABLE ROW LEVEL SECURITY;
ALTER TABLE invoice_payments ENABLE ROW LEVEL SECURITY;

-- The owner, bookkeeper and accountant see invoices; the owner and bookkeeper make and change them.
CREATE POLICY invoice_settings_select ON invoice_settings FOR SELECT USING (app.can_read(business_id));
CREATE POLICY invoice_settings_insert ON invoice_settings FOR INSERT WITH CHECK (app.can_write(business_id));
CREATE POLICY invoice_settings_update ON invoice_settings FOR UPDATE USING (app.can_write(business_id));
CREATE POLICY invoices_select ON invoices FOR SELECT USING (app.can_read(business_id));
CREATE POLICY invoices_insert ON invoices FOR INSERT WITH CHECK (app.can_write(business_id));
CREATE POLICY invoices_update ON invoices FOR UPDATE USING (app.can_write(business_id));
CREATE POLICY invoice_lines_select ON invoice_lines FOR SELECT USING (app.can_read(business_id));
CREATE POLICY invoice_lines_insert ON invoice_lines FOR INSERT WITH CHECK (app.can_write(business_id));
CREATE POLICY invoice_lines_update ON invoice_lines FOR UPDATE USING (app.can_write(business_id));
-- Draft lines are replaced as a whole when a draft is saved; the trigger refuses it once issued.
CREATE POLICY invoice_lines_delete ON invoice_lines FOR DELETE USING (app.can_write(business_id));
CREATE POLICY invoice_payments_select ON invoice_payments FOR SELECT USING (app.can_read(business_id));
CREATE POLICY invoice_payments_insert ON invoice_payments FOR INSERT WITH CHECK (app.can_write(business_id));
CREATE POLICY invoice_payments_update ON invoice_payments FOR UPDATE USING (app.can_write(business_id));

GRANT SELECT, INSERT, UPDATE ON invoice_settings TO ledger_app;
GRANT SELECT, INSERT, UPDATE ON invoices TO ledger_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON invoice_lines TO ledger_app;
GRANT SELECT, INSERT, UPDATE ON invoice_payments TO ledger_app;

SELECT app.audit_table('invoices');
SELECT app.audit_table('invoice_payments');
CREATE TRIGGER audit AFTER INSERT OR UPDATE ON invoice_settings FOR EACH ROW EXECUTE FUNCTION app.audit();
CREATE TRIGGER no_delete BEFORE DELETE ON invoice_settings FOR EACH ROW EXECUTE FUNCTION app.audit();
CREATE TRIGGER audit AFTER INSERT OR UPDATE ON invoice_lines FOR EACH ROW EXECUTE FUNCTION app.audit();

-- What a client sees through their link: an issued invoice that wasn't
-- voided, with what has been paid. Only the business's name and the details
-- it chose to print; no member, category or other client. Null otherwise.
CREATE FUNCTION app.invoice_by_link(p_key text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT jsonb_build_object(
    'business', b.name, 'currency', i.currency, 'number', i.number,
    'issuedOn', i.issued_on, 'dueOn', i.due_on,
    'client', pa.display_name, 'note', i.note,
    'subtotalMinor', i.subtotal_minor, 'taxMinor', i.tax_minor, 'totalMinor', i.total_minor,
    'taxName', r.name, 'taxMilliPct', r.rate_milli_pct,
    'fromDetails', s.from_details, 'paymentInstructions', s.payment_instructions,
    'writtenOff', i.written_off_on IS NOT NULL,
    'paidMinor', coalesce((
      SELECT sum(x.gross_minor - coalesce((SELECT sum(rf.amount_minor) FROM refunds rf WHERE rf.payment_id = x.id AND rf.voided_at IS NULL), 0))
        FROM invoice_payments ip JOIN payments x ON x.id = ip.payment_id
       WHERE ip.invoice_id = i.id AND ip.voided_at IS NULL AND x.voided_at IS NULL), 0),
    'lines', coalesce((
      SELECT jsonb_agg(jsonb_build_object('description', l.description, 'quantityMilli', l.quantity_milli,
                                          'unitMinor', l.unit_minor, 'amountMinor', l.amount_minor, 'taxable', l.taxable) ORDER BY l.position)
        FROM invoice_lines l WHERE l.invoice_id = i.id), '[]'::jsonb))
    FROM invoices i
    JOIN businesses b ON b.id = i.business_id
    JOIN parties pa ON pa.id = i.party_id
    LEFT JOIN sales_tax_rates r ON r.id = i.sales_tax_rate_id
    LEFT JOIN invoice_settings s ON s.business_id = i.business_id
   WHERE i.link_key = p_key AND i.issued_at IS NOT NULL AND i.voided_at IS NULL
$$;

-- The first time the client opens the link.
CREATE FUNCTION app.invoice_link_viewed(p_key text) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  UPDATE invoices SET viewed_at = now()
   WHERE link_key = p_key AND viewed_at IS NULL AND issued_at IS NOT NULL AND voided_at IS NULL
$$;

REVOKE ALL ON FUNCTION app.invoice_by_link(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.invoice_link_viewed(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.invoice_by_link(text) TO ledger_app;
GRANT EXECUTE ON FUNCTION app.invoice_link_viewed(text) TO ledger_app;
