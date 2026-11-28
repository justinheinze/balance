-- Notifications on the installed app (Web Push, no paid service: the
-- browser's own push service delivers them, signed with this copy's VAPID key).
--
-- Two tables, both the member's own:
--   push_subscriptions  one row per device that allowed notifications.
--   notification_prefs  per member per business, what to be told about.
-- Notifications say only what kind of thing is waiting ("3 things to look at
-- in your Inbox"), never amounts, clients or vendors, since they show on a
-- lock screen.

-- ---------------------------------------------------------------------------
-- 1. Devices. Endpoints are the push service's address for one browser on
--    one device; they carry no business data. A device moves to whoever last
--    turned notifications on there, through app.save_push_subscription.
-- ---------------------------------------------------------------------------
CREATE TABLE push_subscriptions (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       uuid NOT NULL REFERENCES auth.users(id) DEFAULT app.current_user_id(),
  endpoint      text NOT NULL UNIQUE CHECK (endpoint ~ '^https://' AND length(endpoint) <= 1000),
  p256dh        text NOT NULL CHECK (length(p256dh) BETWEEN 40 AND 200),
  auth          text NOT NULL CHECK (length(auth) BETWEEN 10 AND 100),
  device        text NOT NULL DEFAULT '' CHECK (length(device) <= 60),
  created_at    timestamptz NOT NULL DEFAULT now(),
  last_sent_at  timestamptz
);
CREATE INDEX push_subscriptions_user ON push_subscriptions (user_id);

ALTER TABLE push_subscriptions ENABLE ROW LEVEL SECURITY;
CREATE POLICY push_subscriptions_own ON push_subscriptions
  USING (user_id = app.current_user_id()) WITH CHECK (user_id = app.current_user_id());
GRANT SELECT, DELETE ON push_subscriptions TO ledger_app;
GRANT UPDATE (last_sent_at) ON push_subscriptions TO ledger_app;

-- Saves this device for the signed-in user, taking it over from anyone who
-- used it before (the same browser has one endpoint).
CREATE FUNCTION app.save_push_subscription(p_endpoint text, p_p256dh text, p_auth text, p_device text)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF app.current_user_id() IS NULL THEN
    RAISE EXCEPTION 'Sign in first' USING ERRCODE = 'insufficient_privilege';
  END IF;
  INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth, device)
  VALUES (app.current_user_id(), p_endpoint, p_p256dh, p_auth, left(coalesce(p_device, ''), 60))
  ON CONFLICT (endpoint) DO UPDATE
    SET user_id = EXCLUDED.user_id, p256dh = EXCLUDED.p256dh, auth = EXCLUDED.auth,
        device = EXCLUDED.device, created_at = now(), last_sent_at = NULL;
END $$;
REVOKE ALL ON FUNCTION app.save_push_subscription(text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.save_push_subscription(text, text, text, text) TO ledger_app;

-- ---------------------------------------------------------------------------
-- 2. What each member wants to hear about, per business. No row: nothing.
-- ---------------------------------------------------------------------------
CREATE TABLE notification_prefs (
  business_id        uuid NOT NULL REFERENCES businesses(id),
  user_id            uuid NOT NULL REFERENCES auth.users(id) DEFAULT app.current_user_id(),
  inbox              boolean NOT NULL DEFAULT true,
  year_end           boolean NOT NULL DEFAULT true,
  -- How many Inbox items the last notification counted, so the daily check
  -- only speaks up when there's something new.
  last_inbox_count   integer NOT NULL DEFAULT 0 CHECK (last_inbox_count >= 0),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (business_id, user_id),
  FOREIGN KEY (business_id, user_id) REFERENCES memberships (business_id, user_id)
);

ALTER TABLE notification_prefs ENABLE ROW LEVEL SECURITY;
CREATE POLICY notification_prefs_own ON notification_prefs
  USING (user_id = app.current_user_id() AND app.is_member(business_id))
  WITH CHECK (user_id = app.current_user_id() AND app.is_member(business_id));
GRANT SELECT, INSERT, UPDATE, DELETE ON notification_prefs TO ledger_app;

-- Background work: who to check after the daily sync. Ids only; the check
-- itself runs as each member, so row-level security still applies.
CREATE FUNCTION app.notifications_due()
RETURNS TABLE (business_id uuid, user_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT n.business_id, n.user_id
    FROM notification_prefs n
    JOIN memberships m ON m.business_id = n.business_id AND m.user_id = n.user_id AND m.revoked_at IS NULL
   WHERE n.inbox AND EXISTS (SELECT 1 FROM push_subscriptions s WHERE s.user_id = n.user_id)
   LIMIT 5000
$$;
REVOKE ALL ON FUNCTION app.notifications_due() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.notifications_due() TO ledger_app;
