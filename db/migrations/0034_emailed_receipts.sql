-- 0034_emailed_receipts
-- Receipts by email. A business gets a private address; anything sent or
-- forwarded to it waits here until someone attaches it to an expense, records
-- a new expense from it, or says it isn't a receipt.
--
-- The address is the only gate: mail arrives with no signed-in member, so the
-- two functions at the bottom are what the mail route may call, and they need
-- the address key. Filing and dismissing run as a member, under row-level
-- security, like everything else.

-- An email that is itself the receipt (no attachment) is kept as plain text.
ALTER TABLE receipts DROP CONSTRAINT receipts_content_type_check;
ALTER TABLE receipts ADD CONSTRAINT receipts_content_type_check
  CHECK (content_type IN ('image/jpeg', 'image/png', 'image/heic', 'image/webp', 'application/pdf', 'text/plain'));

CREATE TABLE receipt_mailboxes (
  business_id  uuid PRIMARY KEY REFERENCES businesses(id),
  address_key  text NOT NULL UNIQUE CHECK (address_key ~ '^[a-z0-9]{20,40}$'),
  created_by   uuid REFERENCES auth.users(id) DEFAULT app.current_user_id(),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER touch BEFORE UPDATE ON receipt_mailboxes FOR EACH ROW EXECUTE FUNCTION app.touch();

CREATE TABLE emailed_receipts (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id          uuid NOT NULL REFERENCES businesses(id),
  blob_pathname        text NOT NULL UNIQUE,
  content_type         text NOT NULL CHECK (content_type IN ('image/jpeg', 'image/png', 'image/heic', 'image/webp', 'application/pdf', 'text/plain')),
  byte_size            integer NOT NULL CHECK (byte_size BETWEEN 1 AND 20000000),
  sha256               bytea NOT NULL,
  -- Who sent it and what it was called, as the mail said. Shown to members only.
  sender               text NOT NULL CHECK (length(sender) <= 200),
  subject              text NOT NULL CHECK (length(subject) <= 200),
  file_name            text CHECK (length(file_name) <= 200),
  -- Read off the email's own text, when it had any. Only ever suggestions.
  guessed_total_minor  bigint,
  guessed_on           date,
  guessed_vendor       text CHECK (length(guessed_vendor) <= 120),
  received_at          timestamptz NOT NULL DEFAULT now(),
  -- Filed: the expense it went to and the receipt row made from it.
  expense_id           uuid,
  receipt_id           uuid,
  filed_at             timestamptz,
  filed_by             uuid REFERENCES auth.users(id),
  dismissed_at         timestamptz,
  dismissed_by         uuid REFERENCES auth.users(id),
  UNIQUE (business_id, id),
  UNIQUE (business_id, sha256),
  CHECK (blob_pathname LIKE 'receipts/' || business_id::text || '/emailed/%'),
  CHECK (num_nonnulls(filed_at, dismissed_at) <= 1),
  CHECK ((filed_at IS NULL) = (expense_id IS NULL)),
  FOREIGN KEY (business_id, expense_id) REFERENCES expenses (business_id, id),
  FOREIGN KEY (business_id, receipt_id) REFERENCES receipts (business_id, id)
);
CREATE INDEX emailed_receipts_waiting ON emailed_receipts (business_id, received_at) WHERE filed_at IS NULL AND dismissed_at IS NULL;

ALTER TABLE receipt_mailboxes ENABLE ROW LEVEL SECURITY;
ALTER TABLE emailed_receipts  ENABLE ROW LEVEL SECURITY;

-- The address lets anyone who has it put files in front of the business, so
-- only those who can record expenses see or change it.
CREATE POLICY receipt_mailboxes_select ON receipt_mailboxes FOR SELECT USING (app.can_write(business_id));
CREATE POLICY receipt_mailboxes_insert ON receipt_mailboxes FOR INSERT WITH CHECK (app.can_write(business_id));
CREATE POLICY receipt_mailboxes_update ON receipt_mailboxes FOR UPDATE USING (app.can_write(business_id));

-- Members who can read receipts see what arrived; filing or dismissing is an
-- update by someone who can write. Rows are only ever added by the mail route.
CREATE POLICY emailed_receipts_select ON emailed_receipts FOR SELECT USING (app.can_read(business_id));
CREATE POLICY emailed_receipts_update ON emailed_receipts FOR UPDATE USING (app.can_write(business_id));

GRANT SELECT, INSERT, UPDATE ON receipt_mailboxes TO ledger_app;
GRANT SELECT, UPDATE ON emailed_receipts TO ledger_app;

-- The mailbox is left out of the audit log on purpose: the log would keep every old address key readable.
CREATE TRIGGER audit AFTER INSERT OR UPDATE ON emailed_receipts  FOR EACH ROW EXECUTE FUNCTION app.audit();
CREATE TRIGGER no_delete BEFORE DELETE ON receipt_mailboxes FOR EACH ROW EXECUTE FUNCTION app.audit();
CREATE TRIGGER no_delete BEFORE DELETE ON emailed_receipts  FOR EACH ROW EXECUTE FUNCTION app.audit();

-- The business behind an address, for mail that has just arrived. Null when
-- the key is unknown, or when the business has had 100 in the last day (an
-- address that leaked shouldn't be able to fill the store).
CREATE FUNCTION app.receipt_mailbox_for(p_key text)
RETURNS TABLE (business_id uuid, currency char(3), time_zone text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT b.id, b.currency, b.time_zone
    FROM receipt_mailboxes m JOIN businesses b ON b.id = m.business_id
   WHERE m.address_key = p_key
     AND (SELECT count(*) FROM emailed_receipts e
           WHERE e.business_id = m.business_id AND e.received_at > now() - interval '1 day') < 100
$$;

-- Records one arrived file. Returns its id, or null when the same file is
-- already there (a forward sent twice) or the key is unknown.
CREATE FUNCTION app.save_emailed_receipt(
  p_key text, p_pathname text, p_content_type text, p_byte_size integer, p_sha256 bytea,
  p_sender text, p_subject text, p_file_name text, p_total bigint, p_on date, p_vendor text
) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE b uuid; r uuid;
BEGIN
  SELECT m.business_id INTO b FROM app.receipt_mailbox_for(p_key) m;
  IF b IS NULL THEN RETURN NULL; END IF;
  INSERT INTO emailed_receipts (business_id, blob_pathname, content_type, byte_size, sha256, sender, subject, file_name,
                                guessed_total_minor, guessed_on, guessed_vendor)
  VALUES (b, p_pathname, p_content_type, p_byte_size, p_sha256, left(p_sender, 200), left(p_subject, 200), left(p_file_name, 200),
          p_total, p_on, left(p_vendor, 120))
  ON CONFLICT (business_id, sha256) DO NOTHING
  RETURNING id INTO r;
  RETURN r;
END $$;

REVOKE ALL ON FUNCTION app.receipt_mailbox_for(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.save_emailed_receipt(text, text, text, integer, bytea, text, text, text, bigint, date, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.receipt_mailbox_for(text) TO ledger_app;
GRANT EXECUTE ON FUNCTION app.save_emailed_receipt(text, text, text, integer, bytea, text, text, text, bigint, date, text) TO ledger_app;
