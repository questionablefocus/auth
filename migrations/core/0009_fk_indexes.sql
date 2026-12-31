-- Foreign-key and expiry indexes so cascading deletes, session/account lookups and expired-session sweeps don't
-- full-scan D1 tables.

CREATE INDEX authorization_codes_session_id ON authorization_codes (session_id);
CREATE INDEX authorization_codes_account_id ON authorization_codes (account_id);
CREATE INDEX app_access_account_id ON app_access (account_id);
CREATE INDEX sessions_expires_at ON sessions (expires_at);
CREATE INDEX app_sessions_account_id ON app_sessions (account_id);
