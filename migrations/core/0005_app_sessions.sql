-- App sessions (PLAN 1.5, A4): one per app sign-in, holding the refresh token the app stays signed in with, for 30
-- days from its last refresh (PLAN Q5).
--
-- The row is the refresh token family. Tokens are `<id>.<secret>`, so any token ever issued in the family names its
-- row; only the current one (refresh_token_hash) refreshes. Each refresh replaces it, keeping the one it replaced in
-- previous_refresh_token_hash and when (rotated_at). Presenting the previous token again within 30 seconds (two of the
-- app's requests refreshing at once) gets the same new token back, from sealed_successor: the new token encrypted with
-- a key derived from the previous one, so it can only be read by someone presenting that token, and never from the
-- database alone; it's cleared once those 30 seconds have passed. Any other retired token is a reuse, and revokes the
-- family (PLAN 1.8).
--
-- session_id is the auth session the app session came from: when it's revoked or expires, so is the app session.
-- authorization_code_hash is the code that started it, so a replayed code revokes it (RFC 6749 4.1.2), even after the
-- code's own row is deleted, a day after it expires.
CREATE TABLE app_sessions (
  id TEXT PRIMARY KEY,
  app_id TEXT NOT NULL,
  account_id TEXT NOT NULL REFERENCES accounts (id),
  session_id TEXT NOT NULL REFERENCES sessions (id),
  authorization_code_hash TEXT NOT NULL UNIQUE,
  refresh_token_hash TEXT NOT NULL,
  previous_refresh_token_hash TEXT,
  sealed_successor TEXT,
  rotated_at TEXT,
  created_at TEXT NOT NULL,
  last_refreshed_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  revoked_at TEXT
);

CREATE INDEX app_sessions_session_id ON app_sessions (session_id);
CREATE INDEX app_sessions_expires_at ON app_sessions (expires_at);
CREATE INDEX app_sessions_sealed_successor_rotated_at ON app_sessions (rotated_at) WHERE sealed_successor IS NOT NULL;
