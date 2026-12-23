-- Connected assistants: invoices and receipts.
--
-- An assistant that may record can now make and issue invoices, record money
-- received on one, and attach a receipt to an expense. Each is listed in
-- assistant_changes like its other changes, so a person can undo it: an
-- invoice is voided, a receipt is taken off the expense.

ALTER TABLE assistant_changes DROP CONSTRAINT assistant_changes_target_table_check;
ALTER TABLE assistant_changes ADD CONSTRAINT assistant_changes_target_table_check
  CHECK (target_table IN ('payments', 'expenses', 'payment_lines', 'expense_lines', 'fees', 'invoices', 'receipts'));
--> statement-breakpoint

-- A receipt is a file, which doesn't fit in a tool call. The assistant asks
-- for a place to send it and gets an address that works once, for one
-- expense, for fifteen minutes. Only the SHA-256 of the address's key is kept.
CREATE TABLE receipt_upload_tickets (
  token_hash   bytea PRIMARY KEY CHECK (octet_length(token_hash) = 32),
  business_id  uuid NOT NULL REFERENCES businesses(id),
  grant_id     uuid NOT NULL REFERENCES assistant_grants(id),
  user_id      uuid NOT NULL REFERENCES auth.users(id) DEFAULT app.current_user_id(),
  expense_id   uuid NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  expires_at   timestamptz NOT NULL DEFAULT now() + interval '15 minutes',
  used_at      timestamptz,
  FOREIGN KEY (business_id, expense_id) REFERENCES expenses (business_id, id)
);
CREATE INDEX receipt_upload_tickets_business ON receipt_upload_tickets (business_id);

ALTER TABLE receipt_upload_tickets ENABLE ROW LEVEL SECURITY;
-- Made by the member the assistant acts as, who must be able to record. Never
-- read back by the app: the upload address is redeemed by the function below.
CREATE POLICY receipt_upload_tickets_insert ON receipt_upload_tickets FOR INSERT
  WITH CHECK (app.can_write(business_id) AND user_id = app.current_user_id() AND used_at IS NULL
              AND expires_at <= now() + interval '15 minutes');
GRANT INSERT ON receipt_upload_tickets TO ledger_app;
--> statement-breakpoint

-- Uses up an upload address and says who it was made for. Nothing comes back
-- when it was used before, has run out, the connection was removed or can no
-- longer record, or the member lost the role that lets them record. Runs with
-- no signed-in user, like the token lookup.
CREATE FUNCTION app.redeem_receipt_upload(p_token_hash bytea)
RETURNS TABLE (grant_id uuid, business_id uuid, user_id uuid, expense_id uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  RETURN QUERY
  UPDATE receipt_upload_tickets t SET used_at = now()
    FROM assistant_grants g, memberships m
   WHERE t.token_hash = p_token_hash AND t.used_at IS NULL AND t.expires_at > now()
     AND g.id = t.grant_id AND g.revoked_at IS NULL AND g.scope = 'read write'
     AND g.business_id = t.business_id AND g.user_id = t.user_id
     AND m.business_id = t.business_id AND m.user_id = t.user_id AND m.revoked_at IS NULL
     AND m.role IN ('owner', 'bookkeeper')
  RETURNING t.grant_id, t.business_id, t.user_id, t.expense_id;
  -- Now and then, clear addresses that ran out more than a day ago.
  IF random() < 0.02 THEN
    DELETE FROM receipt_upload_tickets r WHERE r.expires_at < now() - interval '1 day';
  END IF;
END $$;
REVOKE ALL ON FUNCTION app.redeem_receipt_upload(bytea) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.redeem_receipt_upload(bytea) TO ledger_app;
