-- Indexes for foreign keys that queries filter on, so they don't full-scan the table: an auth session's
-- authorization codes (signing out of an app voids its unredeemed codes) and an account's invite-only access.

CREATE INDEX authorization_codes_session_id ON authorization_codes (session_id);
CREATE INDEX app_access_account_id ON app_access (account_id);
