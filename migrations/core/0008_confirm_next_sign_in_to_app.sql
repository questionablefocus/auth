-- Signing out of one app from the dashboard (PLAN Milestone 3): the next sign-in to that app from this browser asks
-- "Continue to <app> as …? / Not you?", even for an app already used, so it's never silent. One row per auth session
-- and app, cleared when the person continues to that app. created_at also lets the dashboard say, for the 15 minutes an
-- app may take to notice, that it will sign the person out.
--
-- Per app, unlike sessions.confirm_next_app_sign_in (migration 0006, set when an app signs the person out itself):
-- the person is still signed in here and to their other apps, so another app's sign-in has no reason to ask, and
-- continuing to another app mustn't clear this one.
CREATE TABLE confirm_next_sign_in_to_app (
  session_id TEXT NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
  app_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (session_id, app_id)
);
