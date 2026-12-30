-- One pending_sign_ins row per sign-in in progress, at whichever WorkOS step is outstanding:
--   - on its way to the provider: state_hash and code_verifier (the WorkOS leg, PLAN 1.5);
--   - paused for an emailed code (email_verification_required, PLAN 1.3): WorkOS's pending_authentication_token and the
--     address it emailed. The token is stored as WorkOS sent it, because it goes back to WorkOS with the code; it's
--     useless without our WorkOS API key and lasts 10 minutes.
-- provider says which button started it, for the "Check your email" page. Rows only live for 10 minutes, so the table
-- is rebuilt rather than altered.
DROP TABLE pending_sign_ins;

CREATE TABLE pending_sign_ins (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  provider TEXT NOT NULL,
  state_hash TEXT,
  code_verifier TEXT,
  pending_authentication_token TEXT,
  email TEXT,
  authorize_request TEXT CHECK (authorize_request IS NULL OR json_valid(authorize_request)),
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  CHECK (
    (state_hash IS NOT NULL AND code_verifier IS NOT NULL AND pending_authentication_token IS NULL AND email IS NULL)
    OR (state_hash IS NULL AND code_verifier IS NULL AND pending_authentication_token IS NOT NULL AND email IS NOT NULL)
  )
);

CREATE INDEX pending_sign_ins_expires_at ON pending_sign_ins (expires_at);
