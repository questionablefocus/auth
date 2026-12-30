-- Whether WorkOS has confirmed the account's email address, for the ID token's email_verified claim (PLAN 1.6). Brought
-- up to date on every sign-in; 0 (unconfirmed) until an existing account's next one.
ALTER TABLE accounts ADD COLUMN email_verified INTEGER NOT NULL DEFAULT 0 CHECK (email_verified IN (0, 1));
