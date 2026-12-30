-- Signing in to apps (PLAN 1.5, A3). Apps themselves are registered in code (app/apps.ts), so app_id is the registry's
-- ID, not a foreign key.

-- pending_sign_ins.authorize_request holds the paused /authorize request as its query string, the form it's carried in
-- everywhere else, rather than JSON. Rows only live for 10 minutes, so the table is rebuilt rather than altered.
DROP TABLE pending_sign_ins;

CREATE TABLE pending_sign_ins (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  provider TEXT NOT NULL,
  state_hash TEXT,
  code_verifier TEXT,
  pending_authentication_token TEXT,
  email TEXT,
  authorize_request TEXT,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  CHECK (
    (state_hash IS NOT NULL AND code_verifier IS NOT NULL AND pending_authentication_token IS NULL AND email IS NULL)
    OR (state_hash IS NULL AND code_verifier IS NULL AND pending_authentication_token IS NOT NULL AND email IS NOT NULL)
  )
);

CREATE INDEX pending_sign_ins_expires_at ON pending_sign_ins (expires_at);

-- Which apps each account has signed in to. No row yet means the next sign-in to that app asks "Continue to <app> as
-- …?" first (PLAN Q4).
CREATE TABLE app_usage (
  account_id TEXT NOT NULL REFERENCES accounts (id),
  app_id TEXT NOT NULL,
  first_signed_in_at TEXT NOT NULL,
  last_signed_in_at TEXT NOT NULL,
  PRIMARY KEY (account_id, app_id)
);

-- The accounts allowed to use each invite-only app (PLAN Q1). Open apps ignore it. Empty at launch.
CREATE TABLE app_access (
  app_id TEXT NOT NULL,
  account_id TEXT NOT NULL REFERENCES accounts (id),
  granted_at TEXT NOT NULL,
  PRIMARY KEY (app_id, account_id)
);

-- One-time codes /authorize sends back to an app, redeemed once at /token within 60 seconds. Found by the code's
-- SHA-256 hash. session_id is the auth session the code was issued in, for A4's app sessions to hang off. Kept for a
-- day after expiring, so a replayed code is still recognised, then deleted as new codes are issued.
CREATE TABLE authorization_codes (
  id TEXT PRIMARY KEY,
  code_hash TEXT NOT NULL UNIQUE,
  app_id TEXT NOT NULL,
  account_id TEXT NOT NULL REFERENCES accounts (id),
  session_id TEXT NOT NULL REFERENCES sessions (id),
  redirect_uri TEXT NOT NULL,
  code_challenge TEXT NOT NULL,
  nonce TEXT,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used INTEGER NOT NULL DEFAULT 0 CHECK (used IN (0, 1))
);

CREATE INDEX authorization_codes_expires_at ON authorization_codes (expires_at);
