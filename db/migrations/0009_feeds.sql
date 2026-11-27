-- 0009_feeds
-- Phase 2, automatic feeds. Five changes:
--   1. Onboarding answers about how money comes in and goes out. They decide
--      which sources a business is offered and which screens it sees.
--   2. Connections that hold credentials: who connected them, which account
--      at the source they belong to, sync health, and a 'pending' status for
--      a connection that is waiting on the user to finish authorizing.
--   3. connection_secrets: encrypted credentials, kept apart from connections.
--   4. Small additions the review inbox needs: why a raw event failed to
--      normalize, a bank line matched to a client payment, rules that apply
--      themselves, and dismissed inbox items.
--   5. Two narrow SECURITY DEFINER functions so scheduled syncs and webhooks
--      can find the connection to work on. All data work still runs as a
--      signed-in member under row-level security.
-- No platform names appear here; adapter keys are data.

-- ---------------------------------------------------------------------------
-- 1. How money comes in and goes out (answered in onboarding, editable later)
-- ---------------------------------------------------------------------------
CREATE TYPE bank_feed_mode AS ENUM ('automatic', 'statement_upload', 'none');

ALTER TABLE business_profiles
  -- Ways clients pay. NULL = not answered (every screen stays visible).
  ADD COLUMN payment_channels text[]
    CHECK (payment_channels <@ ARRAY['card_processor', 'booking_platform', 'cash', 'check', 'transfer']),
  -- The adapter key the owner picked for card payments and for booking
  -- software, or 'other' when theirs isn't supported yet (then they import
  -- its export files). NULL = not answered.
  ADD COLUMN card_processor_key text CHECK (card_processor_key ~ '^[a-z][a-z0-9_-]*$'),
  ADD COLUMN booking_platform_key text CHECK (booking_platform_key ~ '^[a-z][a-z0-9_-]*$'),
  -- Free-text name when booking_platform_key = 'other', so the import can be labelled.
  ADD COLUMN booking_platform_name text CHECK (length(booking_platform_name) BETWEEN 1 AND 60),
  ADD COLUMN bank_feed_mode bank_feed_mode;

-- ---------------------------------------------------------------------------
-- 2. Connections that hold credentials
-- ---------------------------------------------------------------------------
-- 'pending': created when the owner starts connecting; becomes 'active' once
-- authorization finishes. (A new enum value can't be used in the same
-- transaction that adds it; nothing below uses it.)
ALTER TYPE connection_status ADD VALUE IF NOT EXISTS 'pending' BEFORE 'active';

ALTER TABLE connections
  -- The member the scheduled sync acts as. Background work runs under this
  -- person's row-level security, so if they lose access the sync stops.
  ADD COLUMN connected_by uuid REFERENCES auth.users(id) DEFAULT app.current_user_id(),
  -- The account at the source this connection reads (an opaque id the
  -- source assigns, never a bank account number). Used to route webhooks.
  ADD COLUMN external_account_ref text CHECK (length(external_account_ref) BETWEEN 1 AND 255),
  ADD COLUMN last_synced_at timestamptz,
  ADD COLUMN last_sync_error text CHECK (length(last_sync_error) <= 500);

-- One live connection per source account, so a webhook names exactly one.
CREATE UNIQUE INDEX connections_external_account
  ON connections (adapter_key, external_account_ref)
  WHERE external_account_ref IS NOT NULL AND status <> 'disconnected';

-- ---------------------------------------------------------------------------
-- 3. Encrypted credentials
-- Ciphertext only (AES-256-GCM; the key lives in the server's environment,
-- never in the database). The app reads it server-side to sync; it is never
-- sent to the browser or logged. Disconnecting deletes the row, which is why
-- this table is not under the no-delete audit trigger; connection changes
-- themselves are audited on connections.
-- ---------------------------------------------------------------------------
CREATE TABLE connection_secrets (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id    uuid NOT NULL REFERENCES businesses(id),
  connection_id  uuid NOT NULL,
  key_id         text NOT NULL CHECK (key_id ~ '^[a-z0-9_-]{1,32}$'),
  ciphertext     bytea NOT NULL CHECK (octet_length(ciphertext) BETWEEN 29 AND 65536),
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (connection_id),
  FOREIGN KEY (business_id, connection_id) REFERENCES connections (business_id, id)
);
CREATE TRIGGER touch BEFORE UPDATE ON connection_secrets FOR EACH ROW EXECUTE FUNCTION app.touch();

ALTER TABLE connection_secrets ENABLE ROW LEVEL SECURITY;
-- Owners and bookkeepers can run a sync, which needs to read (and, for
-- tokens that expire, refresh) the ciphertext. Only owners add or remove.
CREATE POLICY connection_secrets_select ON connection_secrets FOR SELECT USING (app.can_write(business_id));
CREATE POLICY connection_secrets_insert ON connection_secrets FOR INSERT WITH CHECK (app.is_owner(business_id));
CREATE POLICY connection_secrets_update ON connection_secrets FOR UPDATE USING (app.can_write(business_id));
CREATE POLICY connection_secrets_delete ON connection_secrets FOR DELETE USING (app.is_owner(business_id));
GRANT SELECT, INSERT, DELETE ON connection_secrets TO ledger_app;
GRANT UPDATE (key_id, ciphertext) ON connection_secrets TO ledger_app;

-- ---------------------------------------------------------------------------
-- 4a. Why a raw event could not be normalized, shown in the inbox.
--     The append-only guard now allows normalized_at and normalize_error.
-- ---------------------------------------------------------------------------
ALTER TABLE raw_events ADD COLUMN normalize_error text CHECK (length(normalize_error) <= 500);

CREATE OR REPLACE FUNCTION app.raw_events_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'raw_events is append-only';
  END IF;
  IF (to_jsonb(NEW) - 'normalized_at' - 'normalize_error') IS DISTINCT FROM
     (to_jsonb(OLD) - 'normalized_at' - 'normalize_error') THEN
    RAISE EXCEPTION 'raw_events is append-only; only normalized_at and normalize_error may change';
  END IF;
  RETURN NEW;
END $$;
GRANT UPDATE (normalize_error) ON raw_events TO ledger_app;

-- ---------------------------------------------------------------------------
-- 4b. A money-in bank line can be a client payment (a transfer or payment
--     app deposit), not only a processor deposit.
-- ---------------------------------------------------------------------------
ALTER TABLE bank_transactions
  ADD COLUMN matched_payment_id uuid,
  ADD FOREIGN KEY (business_id, matched_payment_id) REFERENCES payments (business_id, id),
  DROP CONSTRAINT bank_transactions_check,
  ADD CONSTRAINT bank_transactions_one_match
    CHECK (num_nonnulls(matched_payout_id, matched_expense_id, matched_payment_id) <= 1);
CREATE UNIQUE INDEX bank_transactions_one_per_payment
  ON bank_transactions (matched_payment_id) WHERE matched_payment_id IS NOT NULL AND voided_at IS NULL;

-- ---------------------------------------------------------------------------
-- 4c. Rules: optionally apply without asking, and name a vendor.
--     auto_apply rules turn a matching money-out bank line into an expense
--     during sync; others only suggest in the inbox.
-- ---------------------------------------------------------------------------
ALTER TABLE categorization_rules
  ADD COLUMN auto_apply boolean NOT NULL DEFAULT false,
  ADD COLUMN vendor_party_id uuid,
  ADD FOREIGN KEY (business_id, vendor_party_id) REFERENCES parties (business_id, id),
  ADD CONSTRAINT rules_name_length CHECK (length(name) BETWEEN 1 AND 120);

-- ---------------------------------------------------------------------------
-- 4d. Inbox items a person looked at and set aside ("not an expense",
--     "this deposit is fine"). The inbox itself is computed from the ledger;
--     this only remembers the decisions. Undoing sets undone_at.
-- ---------------------------------------------------------------------------
CREATE TABLE review_dismissals (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id   uuid NOT NULL REFERENCES businesses(id),
  kind          text NOT NULL CHECK (kind ~ '^[a-z_]{1,40}$'),
  record_table  text NOT NULL CHECK (record_table IN
                  ('bank_transactions', 'payouts', 'payments', 'expenses', 'raw_events', 'external_refs')),
  record_id     uuid NOT NULL,
  reason        text NOT NULL CHECK (reason ~ '^[a-z_]{1,40}$'),
  dismissed_by  uuid NOT NULL REFERENCES auth.users(id) DEFAULT app.current_user_id(),
  dismissed_at  timestamptz NOT NULL DEFAULT now(),
  undone_at     timestamptz,
  UNIQUE (business_id, id)
);
CREATE UNIQUE INDEX review_dismissals_active
  ON review_dismissals (business_id, kind, record_id) WHERE undone_at IS NULL;

ALTER TABLE review_dismissals ENABLE ROW LEVEL SECURITY;
CREATE POLICY review_dismissals_select ON review_dismissals FOR SELECT USING (app.can_read(business_id));
CREATE POLICY review_dismissals_insert ON review_dismissals FOR INSERT
  WITH CHECK (app.can_write(business_id) AND dismissed_by = app.current_user_id());
CREATE POLICY review_dismissals_update ON review_dismissals FOR UPDATE USING (app.can_write(business_id));
GRANT SELECT, INSERT ON review_dismissals TO ledger_app;
GRANT UPDATE (undone_at) ON review_dismissals TO ledger_app;
SELECT app.audit_table('review_dismissals');

-- ---------------------------------------------------------------------------
-- 5. Background work: find the connection, then act as the member who
--    connected it. These return ids only, never settings or secrets.
-- ---------------------------------------------------------------------------

-- Active, credentialed connections not synced in the last p_min_age.
CREATE FUNCTION app.connections_due_for_sync(p_min_age interval)
RETURNS TABLE (connection_id uuid, business_id uuid, connected_by uuid, adapter_key text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT c.id, c.business_id, c.connected_by, c.adapter_key
    FROM connections c
   WHERE c.status = 'active' AND c.credentials_ref IS NOT NULL AND c.connected_by IS NOT NULL
     AND (c.last_synced_at IS NULL OR c.last_synced_at < now() - p_min_age)
   ORDER BY c.last_synced_at NULLS FIRST
   LIMIT 50
$$;

-- The live connection for a source account named in a verified webhook.
CREATE FUNCTION app.connection_for_webhook(p_adapter_key text, p_account_ref text)
RETURNS TABLE (connection_id uuid, business_id uuid, connected_by uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT c.id, c.business_id, c.connected_by
    FROM connections c
   WHERE c.adapter_key = p_adapter_key AND c.external_account_ref = p_account_ref
     AND c.status = 'active'
$$;

-- Records that a background sync could not run (for example, the member it
-- acts as lost access). Only touches sync health, nothing else.
CREATE FUNCTION app.record_sync_failure(p_connection_id uuid, p_error text, p_needs_reauth boolean)
RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  UPDATE connections
     SET last_sync_error = left(p_error, 500),
         last_synced_at = now(),
         status = CASE WHEN p_needs_reauth THEN 'needs_reauth'::connection_status ELSE status END
   WHERE id = p_connection_id AND status = 'active'
$$;

REVOKE ALL ON FUNCTION app.connections_due_for_sync(interval) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.connection_for_webhook(text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.record_sync_failure(uuid, text, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.connections_due_for_sync(interval) TO ledger_app;
GRANT EXECUTE ON FUNCTION app.connection_for_webhook(text, text) TO ledger_app;
GRANT EXECUTE ON FUNCTION app.record_sync_failure(uuid, text, boolean) TO ledger_app;

-- Owners and bookkeepers may update connections (sync cursor, health). The
-- credential pointer and source account may only be set by an owner.
CREATE FUNCTION app.connections_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.credentials_ref IS DISTINCT FROM OLD.credentials_ref
      OR NEW.external_account_ref IS DISTINCT FROM OLD.external_account_ref
      OR NEW.connected_by IS DISTINCT FROM OLD.connected_by)
     AND NOT app.is_owner(NEW.business_id) THEN
    RAISE EXCEPTION 'Only an owner can change how a connection is authorized';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard BEFORE UPDATE ON connections FOR EACH ROW EXECUTE FUNCTION app.connections_guard();

-- ---------------------------------------------------------------------------
-- 6. A processor can give back part of its fee when a payment is refunded.
--    That is a negative fee (it lowers fee expense), recorded on the refund's
--    date so each deposit's fees add up exactly. Zero stays invalid.
-- ---------------------------------------------------------------------------
ALTER TABLE fees DROP CONSTRAINT fees_amount_minor_check,
  ADD CONSTRAINT fees_amount_nonzero CHECK (amount_minor <> 0);
