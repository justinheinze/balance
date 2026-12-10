-- Cheaper row-level permission checks. Nobody gains or loses access.
--
-- Every policy asks app.can_read(business_id) (or a sibling) for each row.
-- Those called app.has_role, a SECURITY DEFINER function Postgres cannot fold
-- into the query, so the membership lookup ran once per row, including rows
-- of other businesses the scan passed over.
--
-- The question has two halves: "is this row in the selected business?" (a
-- plain comparison) and "does the current user hold one of these roles in the
-- selected business?" (the same answer for every row). app.role_in answers
-- the second half and takes no row value, so Postgres asks it once per query.
-- app.has_role becomes a plain expression Postgres folds into the query, and
-- the comparison can use an index on business_id.

CREATE FUNCTION app.role_in(allowed membership_role[])
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT EXISTS (
    SELECT 1 FROM memberships m
     WHERE m.business_id = app.current_business_id()
       AND m.user_id = app.current_user_id()
       AND m.revoked_at IS NULL
       AND m.role = ANY (allowed)
  )
$$;
--> statement-breakpoint

-- Same answer as before: the row's business is the selected one, and the
-- user holds an allowed role there. No SECURITY DEFINER, no SET, one
-- expression, so it is folded into the calling query.
-- The last line makes the answer false, never unknown, when no business is
-- given: functions that say IF NOT app.is_owner(b) THEN RAISE rely on that.
-- (The old version answered unknown when no business was selected for the
-- request, which such a guard let through; it now answers false.)
CREATE OR REPLACE FUNCTION app.has_role(target_business uuid, allowed membership_role[])
RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT target_business = app.current_business_id()
     AND app.role_in(allowed)
     AND target_business IS NOT NULL
$$;
--> statement-breakpoint

-- Payments, their lines and tenders also let staff see what they entered
-- today. With an OR in the rule Postgres checks the role per row again, so
-- these three ask it once through a sub-select. app.staff_owns_payment
-- already requires the selected business (through app.can_enter), so putting
-- the business comparison in front changes nothing.
ALTER POLICY payments_select ON payments USING (
  business_id = app.current_business_id()
  AND ((SELECT app.role_in('{owner,bookkeeper,accountant}'))
       OR app.staff_owns_payment(business_id, id)));
--> statement-breakpoint
ALTER POLICY lines_select ON payment_lines USING (
  business_id = app.current_business_id()
  AND ((SELECT app.role_in('{owner,bookkeeper,accountant}'))
       OR app.staff_owns_payment(business_id, payment_id)));
--> statement-breakpoint
ALTER POLICY tenders_select ON payment_tenders USING (
  business_id = app.current_business_id()
  AND ((SELECT app.role_in('{owner,bookkeeper,accountant}'))
       OR app.staff_owns_payment(business_id, payment_id)));
--> statement-breakpoint
ALTER POLICY raw_events_select ON raw_events USING (
  business_id = app.current_business_id()
  AND ((SELECT app.role_in('{owner,bookkeeper,accountant}'))
       OR ((SELECT app.role_in('{owner,bookkeeper,staff,accountant}'))
           AND received_by = app.current_user_id())));
--> statement-breakpoint

-- The tables that hold the most rows per business ask the role once per
-- query too. Each rule below is the one it replaces, written out: the row is
-- in the selected business and the user holds one of the same roles there.
ALTER POLICY audit_log_select ON audit_log USING (
  business_id = app.current_business_id()
  AND (SELECT app.role_in('{owner,accountant}')));
--> statement-breakpoint
ALTER POLICY bank_tx_select ON bank_transactions USING (
  business_id = app.current_business_id()
  AND (SELECT app.role_in('{owner,bookkeeper,accountant}')));
--> statement-breakpoint
ALTER POLICY expense_lines_select ON expense_lines USING (
  business_id = app.current_business_id()
  AND (SELECT app.role_in('{owner,bookkeeper,accountant}')));
--> statement-breakpoint
ALTER POLICY expenses_select ON expenses USING (
  business_id = app.current_business_id()
  AND (SELECT app.role_in('{owner,bookkeeper,accountant}')));
--> statement-breakpoint
ALTER POLICY external_refs_select ON external_refs USING (
  business_id = app.current_business_id()
  AND (SELECT app.role_in('{owner,bookkeeper,staff,accountant}')));
--> statement-breakpoint
ALTER POLICY fees_select ON fees USING (
  business_id = app.current_business_id()
  AND (SELECT app.role_in('{owner,bookkeeper,accountant}')));
--> statement-breakpoint
ALTER POLICY payout_items_select ON payout_items USING (
  business_id = app.current_business_id()
  AND (SELECT app.role_in('{owner,bookkeeper,accountant}')));
--> statement-breakpoint
ALTER POLICY payouts_select ON payouts USING (
  business_id = app.current_business_id()
  AND (SELECT app.role_in('{owner,bookkeeper,accountant}')));
--> statement-breakpoint
ALTER POLICY refund_lines_select ON refund_lines USING (
  business_id = app.current_business_id()
  AND (SELECT app.role_in('{owner,bookkeeper,accountant}')));
--> statement-breakpoint
ALTER POLICY refunds_select ON refunds USING (
  business_id = app.current_business_id()
  AND (SELECT app.role_in('{owner,bookkeeper,accountant}')));
