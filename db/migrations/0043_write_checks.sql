-- A check the database can make while it writes, so the app doesn't have to
-- stop and ask.
--
-- Writing a payment used to take about 27 trips to the database: look up the
-- client, wait; look up the category, wait; write a line, wait. Most of those
-- trips only fetched an id for the next statement, or checked that a record a
-- row refers to exists. Now each statement looks up what it needs itself, and
-- the app sends a whole batch of rows before reading any answer.
--
-- app.need is the check: it hands back the id it was given, or stops the
-- statement with the message it was given when there is none. The messages
-- are the ones the app used to raise ("parties with external id … not
-- imported yet"), so the review inbox reads the same as before.
--
-- It reads and changes nothing, and runs with the caller's own rights.
CREATE FUNCTION app.need(id uuid, problem text)
RETURNS uuid
LANGUAGE plpgsql AS $$
BEGIN
  IF id IS NULL THEN
    RAISE EXCEPTION '%', problem;
  END IF;
  RETURN id;
END
$$;
