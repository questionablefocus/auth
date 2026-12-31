-- "Last used" on the "Your apps" dashboard (PLAN Milestone 3). An account uses an app when it signs in to it and each
-- time the app's server refreshes its app session successfully, which apps do at most every 15 minutes while someone
-- is using them, so this moves at most that often per app session. app_sessions.last_refreshed_at can't stand in for
-- it: app sessions are deleted a day after they expire.
ALTER TABLE app_usage ADD COLUMN last_used_at TEXT;

UPDATE app_usage SET last_used_at = max(
  last_signed_in_at,
  coalesce(
    (SELECT max(last_refreshed_at) FROM app_sessions
     WHERE app_sessions.account_id = app_usage.account_id AND app_sessions.app_id = app_usage.app_id),
    last_signed_in_at
  )
);
