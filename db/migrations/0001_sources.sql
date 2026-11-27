-- 0001_sources
-- Where data comes from: connections, the append-only raw event store and the
-- external_refs link table. Platform names appear here only as data values
-- (adapter_key / source strings), never as columns or enum values.

-- ---------------------------------------------------------------------------
-- Connections: one linked source per business (manual, csv, later others).
-- ---------------------------------------------------------------------------
CREATE TYPE connection_status AS ENUM ('active', 'needs_reauth', 'disconnected');

CREATE TABLE connections (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id      uuid NOT NULL REFERENCES businesses(id),
  adapter_key      text NOT NULL CHECK (adapter_key ~ '^[a-z][a-z0-9_-]*$'),
  display_name     text NOT NULL,
  status           connection_status NOT NULL DEFAULT 'active',
  sync_cursor      jsonb,
  -- Pointer to an encrypted secret held outside this table (never the
  -- token itself). Null for manual and CSV.
  credentials_ref  text,
  -- Adapter-specific settings, e.g. a saved CSV column mapping.
  settings         jsonb NOT NULL DEFAULT '{}',
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, id)
);
CREATE TRIGGER touch BEFORE UPDATE ON connections FOR EACH ROW EXECUTE FUNCTION app.touch();

-- ---------------------------------------------------------------------------
-- Raw events: each source payload exactly as received.
-- Unique on (business, source, external_id, payload_hash): replaying the same
-- payload is a no-op, while a changed version of the same record (a status
-- change, a corrected manual entry) is kept as a new row. Never updated or
-- deleted, so any import can be replayed after a mapping fix.
-- ---------------------------------------------------------------------------
CREATE TABLE raw_events (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id    uuid NOT NULL REFERENCES businesses(id),
  connection_id  uuid,
  source         text NOT NULL CHECK (source ~ '^[a-z][a-z0-9_:-]*$'),
  external_id    text NOT NULL CHECK (length(external_id) BETWEEN 1 AND 255),
  payload        jsonb NOT NULL,
  -- sha256 of the payload's jsonb text form (key order normalized by jsonb),
  -- always computed by the trigger below, never trusted from the caller.
  payload_hash   bytea NOT NULL,
  received_at    timestamptz NOT NULL DEFAULT now(),
  received_by    uuid REFERENCES auth.users(id),
  -- Set once the normalizer has processed this row.
  normalized_at  timestamptz,
  UNIQUE (business_id, source, external_id, payload_hash),
  UNIQUE (business_id, id),
  FOREIGN KEY (business_id, connection_id) REFERENCES connections (business_id, id)
);
CREATE INDEX raw_events_latest ON raw_events (business_id, source, external_id, received_at DESC);

CREATE FUNCTION app.raw_events_hash() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.payload_hash := sha256(convert_to(NEW.payload::text, 'UTF8'));
  RETURN NEW;
END $$;
CREATE TRIGGER hash BEFORE INSERT ON raw_events
  FOR EACH ROW EXECUTE FUNCTION app.raw_events_hash();

-- Append-only, apart from the normalizer stamping normalized_at.
CREATE FUNCTION app.raw_events_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'raw_events is append-only';
  END IF;
  IF (to_jsonb(NEW) - 'normalized_at') IS DISTINCT FROM (to_jsonb(OLD) - 'normalized_at') THEN
    RAISE EXCEPTION 'raw_events is append-only; only normalized_at may change';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard BEFORE UPDATE OR DELETE ON raw_events
  FOR EACH ROW EXECUTE FUNCTION app.raw_events_guard();

-- ---------------------------------------------------------------------------
-- external_refs: links any canonical record to the source record(s) behind
-- it, and holds source-only details (e.g. a processor's location id) so
-- canonical tables never need source-specific columns.
-- ---------------------------------------------------------------------------
CREATE TABLE external_refs (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id   uuid NOT NULL REFERENCES businesses(id),
  record_table  text NOT NULL,
  record_id     uuid NOT NULL,
  source        text NOT NULL,
  external_id   text NOT NULL,
  raw_event_id  uuid NOT NULL,
  details       jsonb NOT NULL DEFAULT '{}',
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, source, external_id, record_table),
  FOREIGN KEY (business_id, raw_event_id) REFERENCES raw_events (business_id, id)
);
CREATE INDEX external_refs_record ON external_refs (business_id, record_table, record_id);

-- ---------------------------------------------------------------------------
-- RLS
-- Connections: owners manage, bookkeepers and accountants can see them.
-- Raw events: readers can see; owners, bookkeepers and staff can add
-- (staff entering a payment creates a manual raw event).
-- ---------------------------------------------------------------------------
ALTER TABLE connections   ENABLE ROW LEVEL SECURITY;
ALTER TABLE raw_events    ENABLE ROW LEVEL SECURITY;
ALTER TABLE external_refs ENABLE ROW LEVEL SECURITY;

CREATE POLICY connections_select ON connections FOR SELECT USING (app.is_member(business_id));
CREATE POLICY connections_insert ON connections FOR INSERT WITH CHECK (app.is_owner(business_id));
CREATE POLICY connections_update ON connections FOR UPDATE USING (app.can_write(business_id));

CREATE POLICY raw_events_select ON raw_events FOR SELECT
  USING (app.can_read(business_id) OR (app.is_member(business_id) AND received_by = app.current_user_id()));
CREATE POLICY raw_events_insert ON raw_events FOR INSERT
  WITH CHECK (app.can_enter(business_id) AND received_by IS NOT DISTINCT FROM app.current_user_id());
CREATE POLICY raw_events_update ON raw_events FOR UPDATE
  USING (app.can_enter(business_id));

CREATE POLICY external_refs_select ON external_refs FOR SELECT USING (app.is_member(business_id));
CREATE POLICY external_refs_insert ON external_refs FOR INSERT
  WITH CHECK (app.can_enter(business_id));

GRANT SELECT, INSERT, UPDATE ON connections TO ledger_app;
GRANT SELECT, INSERT, UPDATE (normalized_at) ON raw_events TO ledger_app;
GRANT SELECT, INSERT ON external_refs TO ledger_app;

SELECT app.audit_table('connections');
