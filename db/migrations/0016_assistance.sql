-- 0016_assistance
-- The foundation for Phase 4 (assistance):
-- 1. Which helpers a business has turned on, and its monthly spending cap.
-- 2. The business's own AI provider keys (bring your own key), encrypted.
-- 3. Suggestions the helpers make, kept until a person accepts or rejects them.
-- 4. A usage log for every model call, for the cap and for the owner to see.
-- 5. audit_log.via: which assistant connection made a change, if any.
-- No provider is named here. Which provider a key belongs to is data
-- (adapter_key), the same way connections.adapter_key is.

-- ---------------------------------------------------------------------------
-- 1. Assistance settings. NULL means not answered, which counts as off.
-- ---------------------------------------------------------------------------
ALTER TABLE business_profiles
  ADD COLUMN ai_receipts        boolean,  -- read receipts into expense fields
  ADD COLUMN ai_categories      boolean,  -- suggest categories for unmatched lines
  ADD COLUMN ai_import_mapping  boolean,  -- guess CSV column mappings
  ADD COLUMN ai_questions       boolean,  -- answer questions about the books
  ADD COLUMN ai_send_photos     boolean NOT NULL DEFAULT false,  -- send a receipt photo when its text can't be read
  ADD COLUMN ai_assistants      boolean,  -- allow connected assistants (MCP)
  ADD COLUMN ai_monthly_cap_minor bigint NOT NULL DEFAULT 1000
    CHECK (ai_monthly_cap_minor BETWEEN 0 AND 100000);  -- in the business currency's minor units; $10 by default

-- ---------------------------------------------------------------------------
-- 2. AI provider keys. Ciphertext only (AES-256-GCM, the same key and format
-- as connection_secrets). Only the owner adds, replaces or removes a key;
-- bookkeepers can read the ciphertext because the helpers they use call the
-- model. Removing a key deletes the row, so this table is not under the
-- no-delete audit trigger; adds and removals are logged in ai_key_events.
-- ---------------------------------------------------------------------------
CREATE TABLE ai_keys (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id  uuid NOT NULL REFERENCES businesses(id),
  adapter_key  text NOT NULL CHECK (adapter_key ~ '^[a-z0-9_-]{1,32}$'),
  key_id       text NOT NULL CHECK (key_id ~ '^[a-z0-9_-]{1,32}$'),
  ciphertext   bytea NOT NULL CHECK (octet_length(ciphertext) BETWEEN 29 AND 8192),
  -- The last four characters, so the owner can tell which key it is.
  hint         text NOT NULL CHECK (hint ~ '^[A-Za-z0-9_-]{4}$'),
  added_by     uuid NOT NULL REFERENCES auth.users(id) DEFAULT app.current_user_id(),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, adapter_key)
);
CREATE TRIGGER touch BEFORE UPDATE ON ai_keys FOR EACH ROW EXECUTE FUNCTION app.touch();

ALTER TABLE ai_keys ENABLE ROW LEVEL SECURITY;
CREATE POLICY ai_keys_select ON ai_keys FOR SELECT USING (app.can_write(business_id));
CREATE POLICY ai_keys_insert ON ai_keys FOR INSERT WITH CHECK (app.is_owner(business_id) AND added_by = app.current_user_id());
CREATE POLICY ai_keys_update ON ai_keys FOR UPDATE USING (app.is_owner(business_id))
  WITH CHECK (app.is_owner(business_id) AND added_by = app.current_user_id());
CREATE POLICY ai_keys_delete ON ai_keys FOR DELETE USING (app.is_owner(business_id));
GRANT SELECT, INSERT, DELETE ON ai_keys TO ledger_app;
GRANT UPDATE (key_id, ciphertext, hint, added_by) ON ai_keys TO ledger_app;

CREATE TABLE ai_key_events (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  business_id  uuid NOT NULL REFERENCES businesses(id),
  adapter_key  text NOT NULL CHECK (adapter_key ~ '^[a-z0-9_-]{1,32}$'),
  action       text NOT NULL CHECK (action IN ('added', 'replaced', 'removed')),
  hint         text NOT NULL CHECK (hint ~ '^[A-Za-z0-9_-]{4}$'),
  actor_user_id uuid NOT NULL REFERENCES auth.users(id) DEFAULT app.current_user_id(),
  at           timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ai_key_events_business ON ai_key_events (business_id, at DESC);

ALTER TABLE ai_key_events ENABLE ROW LEVEL SECURITY;
CREATE POLICY ai_key_events_select ON ai_key_events FOR SELECT USING (app.has_role(business_id, '{owner,accountant}'));
CREATE POLICY ai_key_events_insert ON ai_key_events FOR INSERT
  WITH CHECK (app.is_owner(business_id) AND actor_user_id = app.current_user_id());
GRANT SELECT, INSERT ON ai_key_events TO ledger_app;

-- ---------------------------------------------------------------------------
-- 3. Suggestions. A helper writes one row per proposal; nothing reaches the
-- ledger until a person accepts it, which writes through the usual override
-- and rule paths (and so the audit log). Rejections are kept so the same
-- suggestion isn't offered again.
-- ---------------------------------------------------------------------------
CREATE TYPE ai_suggestion_kind AS ENUM ('category', 'receipt', 'import_mapping');
CREATE TYPE ai_suggestion_status AS ENUM ('pending', 'accepted', 'rejected', 'superseded');

CREATE TABLE ai_suggestions (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id     uuid NOT NULL REFERENCES businesses(id),
  kind            ai_suggestion_kind NOT NULL,
  -- What the suggestion is about. Import mappings have no record yet.
  target_table    text CHECK (target_table IN ('bank_transactions', 'expenses', 'expense_lines', 'receipts')),
  target_id       uuid,
  CHECK ((target_table IS NULL) = (target_id IS NULL)),
  payload         jsonb NOT NULL CHECK (jsonb_typeof(payload) = 'object' AND octet_length(payload::text) <= 16384),
  confidence      numeric(5, 4) CHECK (confidence BETWEEN 0 AND 1),
  reason          text CHECK (length(reason) <= 300),
  adapter_key     text NOT NULL CHECK (adapter_key ~ '^[a-z0-9_-]{1,32}$'),
  model           text NOT NULL CHECK (length(model) BETWEEN 1 AND 80),
  prompt_version  text NOT NULL CHECK (prompt_version ~ '^[a-z0-9_.-]{1,40}$'),
  status          ai_suggestion_status NOT NULL DEFAULT 'pending',
  created_by      uuid REFERENCES auth.users(id) DEFAULT app.current_user_id(),
  created_at      timestamptz NOT NULL DEFAULT now(),
  decided_by      uuid REFERENCES auth.users(id),
  decided_at      timestamptz,
  CHECK ((status IN ('accepted', 'rejected')) = (decided_by IS NOT NULL AND decided_at IS NOT NULL))
);
-- At most one open suggestion of a kind per record.
CREATE UNIQUE INDEX ai_suggestions_one_pending
  ON ai_suggestions (business_id, kind, target_table, target_id) WHERE status = 'pending' AND target_id IS NOT NULL;
CREATE INDEX ai_suggestions_target ON ai_suggestions (business_id, target_table, target_id);

ALTER TABLE ai_suggestions ENABLE ROW LEVEL SECURITY;
CREATE POLICY ai_suggestions_select ON ai_suggestions FOR SELECT USING (app.can_write(business_id));
CREATE POLICY ai_suggestions_insert ON ai_suggestions FOR INSERT
  WITH CHECK (app.can_write(business_id) AND status = 'pending' AND decided_by IS NULL);
CREATE POLICY ai_suggestions_update ON ai_suggestions FOR UPDATE USING (app.can_write(business_id))
  WITH CHECK (app.can_write(business_id) AND (decided_by IS NULL OR decided_by = app.current_user_id()));
GRANT SELECT, INSERT ON ai_suggestions TO ledger_app;
GRANT UPDATE (status, decided_by, decided_at) ON ai_suggestions TO ledger_app;
SELECT app.audit_table('ai_suggestions');

-- ---------------------------------------------------------------------------
-- 4. Usage. One row per model call. Cost is in millionths of the business
-- currency's major unit (micros), as the adapter priced it.
-- ---------------------------------------------------------------------------
CREATE TABLE ai_usage (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  business_id    uuid NOT NULL REFERENCES businesses(id),
  feature        text NOT NULL CHECK (feature IN ('receipts', 'categories', 'import_mapping', 'questions', 'key_check')),
  adapter_key    text NOT NULL CHECK (adapter_key ~ '^[a-z0-9_-]{1,32}$'),
  model          text NOT NULL CHECK (length(model) BETWEEN 1 AND 80),
  input_tokens   integer NOT NULL CHECK (input_tokens >= 0),
  output_tokens  integer NOT NULL CHECK (output_tokens >= 0),
  cost_micros    bigint NOT NULL CHECK (cost_micros >= 0),
  ok             boolean NOT NULL,
  user_id        uuid REFERENCES auth.users(id) DEFAULT app.current_user_id(),
  at             timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ai_usage_business_at ON ai_usage (business_id, at);

ALTER TABLE ai_usage ENABLE ROW LEVEL SECURITY;
CREATE POLICY ai_usage_select ON ai_usage FOR SELECT USING (app.can_write(business_id));
CREATE POLICY ai_usage_insert ON ai_usage FOR INSERT
  WITH CHECK (app.can_write(business_id) AND user_id IS NOT DISTINCT FROM app.current_user_id());
GRANT SELECT, INSERT ON ai_usage TO ledger_app;

-- ---------------------------------------------------------------------------
-- 5. Who made a change: the audit trigger also records app.via, which the app
-- sets to a connected assistant's grant when a change comes through one.
-- ---------------------------------------------------------------------------
ALTER TABLE audit_log ADD COLUMN via text CHECK (length(via) <= 120);

CREATE OR REPLACE FUNCTION app.audit() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Financial records are voided, not deleted (%).', TG_TABLE_NAME;
  END IF;
  -- Most tables have id + business_id; businesses itself has only id, and
  -- business_tax_settings only business_id.
  INSERT INTO audit_log (business_id, actor_user_id, action, table_name, record_id, before, after, via)
  VALUES (coalesce(to_jsonb(NEW)->>'business_id', to_jsonb(NEW)->>'id')::uuid,
          app.current_user_id(), lower(TG_OP), TG_TABLE_NAME,
          coalesce(to_jsonb(NEW)->>'id', to_jsonb(NEW)->>'business_id')::uuid,
          CASE WHEN TG_OP = 'UPDATE' THEN to_jsonb(OLD) END, to_jsonb(NEW),
          left(nullif(current_setting('app.via', true), ''), 120));
  RETURN NEW;
END $$;
