-- 0037_sign_in_methods
-- Two more ways to sign in, next to emailed links: Google, and passkeys
-- (Face ID, Touch ID, Windows Hello or a phone). Both are optional and free.
-- Like auth.users, these tables hold no financial data; access is limited by
-- grants, not RLS. Who may sign in is still decided by email address
-- (SIGNUP, src/core/signup.ts), whichever way someone signs in.

-- A Google account linked to a user, by Google's own id for it, so a later
-- change of address at Google still finds the same person.
CREATE TABLE auth.accounts (
  provider            text NOT NULL,
  provider_account_id text NOT NULL,
  user_id             uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  created_at          timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (provider, provider_account_id)
);
CREATE INDEX accounts_user_idx ON auth.accounts (user_id);
GRANT SELECT, INSERT ON auth.accounts TO ledger_app;

-- A passkey someone added after signing in. Only the public key is kept: the
-- private key never leaves their device or password manager.
CREATE TABLE auth.passkeys (
  id           text PRIMARY KEY,           -- the credential id, base64url
  user_id      uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  public_key   bytea NOT NULL,
  counter      bigint NOT NULL DEFAULT 0 CHECK (counter >= 0),
  transports   text[] NOT NULL DEFAULT '{}',
  name         text NOT NULL CHECK (length(name) BETWEEN 1 AND 60),
  backed_up    boolean NOT NULL DEFAULT false,
  created_at   timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz
);
CREATE INDEX passkeys_user_idx ON auth.passkeys (user_id);
GRANT SELECT, INSERT, UPDATE, DELETE ON auth.passkeys TO ledger_app;
