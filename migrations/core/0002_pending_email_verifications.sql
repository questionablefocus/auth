-- A sign-in paused because WorkOS wants the person to prove their email address (email_verification_required): WorkOS
-- has emailed them a code, and the "Check your email" page finishes the sign-in with it. Found by the hash of the token
-- in the __Host-qf_sign_in cookie and deleted once used. pending_authentication_token is stored as WorkOS sent it,
-- because it has to go back to WorkOS with the code; it's useless without our WorkOS API key and lasts 10 minutes.
CREATE TABLE pending_email_verifications (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  pending_authentication_token TEXT NOT NULL,
  email TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);

CREATE INDEX pending_email_verifications_expires_at ON pending_email_verifications (expires_at);
