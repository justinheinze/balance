-- 0028_vendor_app
-- A vendor can belong to one app: every new expense from that vendor is tied
-- to the app as it is recorded, wherever it comes from (typed in, a bank
-- line, a receipt, a feed). Only a new expense with no app takes it, so an
-- expense the owner made shared stays shared.
-- No platform names appear here.

ALTER TABLE parties ADD COLUMN default_app_id uuid;
ALTER TABLE parties ADD CONSTRAINT parties_default_app FOREIGN KEY (business_id, default_app_id) REFERENCES apps (business_id, id);
CREATE INDEX parties_default_app ON parties (default_app_id) WHERE default_app_id IS NOT NULL;

CREATE FUNCTION app.expense_vendor_app() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.app_id IS NULL AND NEW.vendor_party_id IS NOT NULL THEN
    SELECT p.default_app_id INTO NEW.app_id
      FROM parties p JOIN apps a ON a.id = p.default_app_id AND a.archived_at IS NULL
     WHERE p.id = NEW.vendor_party_id AND p.business_id = NEW.business_id;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER vendor_app BEFORE INSERT ON expenses FOR EACH ROW EXECUTE FUNCTION app.expense_vendor_app();
