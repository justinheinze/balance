-- 0033_account_balance
-- What an account held at the end of a day, as the owner or bookkeeper read
-- it off the bank's own page. The cash forecast starts from it and moves it
-- along with the bank lines posted after that day. balance doesn't work a
-- bank balance out of the books: only the bank knows it.

ALTER TABLE accounts
  ADD COLUMN balance_minor bigint,
  ADD COLUMN balance_on    date,
  ADD CONSTRAINT accounts_balance_pair CHECK ((balance_minor IS NULL) = (balance_on IS NULL));
