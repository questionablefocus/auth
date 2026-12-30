-- Signing out (PLAN 1.2, A4b).

-- Set when the person signs out of an app: the next app sign-in in this auth session asks "Continue to <app> as …? /
-- Not you?" even for an app already used, so the next person on a shared device isn't silently signed in as the last.
-- Cleared when they continue. A flag on the auth session, because that's what "this browser" is to the auth service.
ALTER TABLE sessions ADD COLUMN confirm_next_app_sign_in INTEGER NOT NULL DEFAULT 0
  CHECK (confirm_next_app_sign_in IN (0, 1));

-- Revoking an auth session revokes every app session that came from it ("Sign out of all apps", "Not you?", a new
-- sign-in replacing it, and whatever revokes sessions later), in the same write.
CREATE TRIGGER sessions_revoke_app_sessions AFTER UPDATE OF revoked_at ON sessions
WHEN OLD.revoked_at IS NULL AND NEW.revoked_at IS NOT NULL
BEGIN
  UPDATE app_sessions SET revoked_at = NEW.revoked_at WHERE session_id = NEW.id AND revoked_at IS NULL;
END;
