-- Set when the person signs out of an app (PLAN 1.2, "Signing out"): the next app sign-in in this auth session asks
-- "Continue to <app> as …? / Not you?" even for an app already used, so the next person on a shared device isn't
-- silently signed in as the last. Cleared when they continue. A flag on the auth session, because that's what "this
-- browser" is to the auth service.
ALTER TABLE sessions ADD COLUMN confirm_next_app_sign_in INTEGER NOT NULL DEFAULT 0
  CHECK (confirm_next_app_sign_in IN (0, 1));
