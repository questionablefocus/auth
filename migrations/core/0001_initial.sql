-- Accounts, sign-ins in progress and the auth service's own sessions (PLAN 1.5). IDs are ULIDs, times are ISO 8601
-- UTC strings (which sort as they compare), and every token is stored as its SHA-256 hash, never as sent.

-- One per WorkOS user. Found by workos_user_id only, never by email (PLAN 1.3).
CREATE TABLE accounts (
  id TEXT PRIMARY KEY,
  workos_user_id TEXT NOT NULL UNIQUE,
  email TEXT NOT NULL,
  name TEXT,
  picture_url TEXT,
  created_at TEXT NOT NULL,
  last_signed_in_at TEXT NOT NULL
);

-- One per sign-in in progress, found by the hash of the token in the __Host-qf_sign_in cookie, used once by
-- /callback/workos and deleted. authorize_request will hold a paused /authorize request (A3).
CREATE TABLE pending_sign_ins (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  state_hash TEXT NOT NULL,
  code_verifier TEXT NOT NULL,
  authorize_request TEXT CHECK (authorize_request IS NULL OR json_valid(authorize_request)),
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);

CREATE INDEX pending_sign_ins_expires_at ON pending_sign_ins (expires_at);

-- Found by the hash of the token in the __Host-qf_session cookie. workos_session_id is the WorkOS session the
-- sign-in started, revoked (best-effort) on sign-out.
CREATE TABLE sessions (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  account_id TEXT NOT NULL REFERENCES accounts (id),
  workos_session_id TEXT,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  revoked_at TEXT
);

CREATE INDEX sessions_account_id ON sessions (account_id);
