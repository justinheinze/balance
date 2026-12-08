-- 0032_weekly_summary
-- Two more things a member can ask to hear about, per business: a summary of
-- last week every Monday, and a note when a period they report on has just
-- ended (an estimate period, a sales tax filing period, the year). Both go by
-- email when the host has email set up, and as a notification to devices
-- where notifications are on. Off until the member turns them on.

ALTER TABLE notification_prefs
  ADD COLUMN weekly_summary     boolean NOT NULL DEFAULT false,
  ADD COLUMN period_reminders   boolean NOT NULL DEFAULT false,
  -- The Monday that starts the last week summarized, and the last day period
  -- reminders were checked through, so each is sent once.
  ADD COLUMN last_summary_week  date,
  ADD COLUMN last_reminder_on   date;

-- Members who asked for either, with the address to write to. Read by the
-- daily job, which then acts as each member, so row-level security decides
-- what they can see.
CREATE FUNCTION app.summaries_due()
RETURNS TABLE (business_id uuid, user_id uuid, email text, weekly_summary boolean, period_reminders boolean,
               last_summary_week date, last_reminder_on date)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT n.business_id, n.user_id, u.email, n.weekly_summary, n.period_reminders, n.last_summary_week, n.last_reminder_on
    FROM notification_prefs n
    JOIN memberships m ON m.business_id = n.business_id AND m.user_id = n.user_id AND m.revoked_at IS NULL
    JOIN auth.users u ON u.id = n.user_id
   WHERE n.weekly_summary OR n.period_reminders
   LIMIT 5000
$$;
REVOKE ALL ON FUNCTION app.summaries_due() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.summaries_due() TO ledger_app;
