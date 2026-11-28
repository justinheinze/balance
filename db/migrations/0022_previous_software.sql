-- 0022_previous_software
-- Onboarding asks whether the business is bringing records over from another
-- program. The answer turns on the history import and adds it to the setup
-- steps. It holds the key of a program that a history adapter lists, 'other'
-- (another program or a spreadsheet) or 'none'. NULL = not answered.
-- No program names appear here; adapters list them.

ALTER TABLE business_profiles ADD COLUMN previous_software text
  CHECK (previous_software ~ '^[a-z][a-z0-9_-]{0,39}$');
