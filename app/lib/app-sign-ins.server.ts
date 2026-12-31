import { env } from "cloudflare:workers";

import type { RegisteredApp } from "~/apps";

import type { AuthorizeRequest } from "./authorize-request.server";
import { urlWithParameters } from "./request-parameters.server";
import type { SignedInSession } from "./sessions.server";
import { newToken, sha256Hex } from "./tokens.server";
import { newUlid } from "./ulid.server";

/** How long an app has to redeem a code at /token (PLAN 1.5). */
const AUTHORIZATION_CODE_LIFETIME_SECONDS = 60;
/** How long a code is kept after it expires, so a replay is still recognised as one. */
const EXPIRED_CODE_RETENTION_SECONDS = 24 * 60 * 60;

/** Q1: an open app lets every account in; an invite-only one only the accounts listed in `app_access`. */
export async function mayUseApp(app: RegisteredApp, accountId: string): Promise<boolean> {
  return (await appsAccountMayUse([app], accountId)).length > 0;
}

/** The `apps` the account may use (Q1), in the same order. */
export async function appsAccountMayUse(apps: RegisteredApp[], accountId: string): Promise<RegisteredApp[]> {
  const inviteOnly = apps.filter((app) => app.access === "invite_only");
  if (inviteOnly.length === 0) return apps;
  const { results } = await env.CORE_DB.prepare(
    `SELECT app_id AS appId FROM app_access WHERE account_id = ? AND app_id IN (${inviteOnly.map(() => "?").join(", ")})`,
  )
    .bind(accountId, ...inviteOnly.map(({ id }) => id))
    .all<{ appId: string }>();
  const listedIn = new Set(results.map(({ appId }) => appId));
  return apps.filter((app) => app.access === "open" || listedIn.has(app.id));
}

/**
 * Q4: an account that has signed in to an app before goes straight back to it; otherwise it's asked first. So is
 * anyone who has signed out of an app since they last continued (PLAN 1.2, "Signing out"), and anyone who signed out
 * of this app from the dashboard since they last continued to it.
 */
export async function mayContinueSilently(app: RegisteredApp, session: SignedInSession): Promise<boolean> {
  const usage = await env.CORE_DB.prepare(
    `SELECT 1 FROM app_usage JOIN sessions ON sessions.account_id = app_usage.account_id
     WHERE sessions.id = ?1 AND app_usage.app_id = ?2 AND sessions.confirm_next_app_sign_in = 0
       AND NOT EXISTS (SELECT 1 FROM confirm_next_sign_in_to_app WHERE session_id = ?1 AND app_id = ?2)`,
  )
    .bind(session.sessionId, app.id)
    .first();
  return usage !== null;
}

/**
 * Marks the auth session `sessionId` as the person signs out of `appId` from the dashboard, so the next sign-in to that
 * app in that browser asks "Continue as …? / Not you?". Signing out again restarts the mark's clock.
 */
export function confirmNextSignInToApp(sessionId: string, appId: string): D1PreparedStatement {
  return env.CORE_DB.prepare(
    `INSERT INTO confirm_next_sign_in_to_app (session_id, app_id, created_at) VALUES (?, ?, ?)
     ON CONFLICT (session_id, app_id) DO UPDATE SET created_at = excluded.created_at`,
  ).bind(sessionId, appId, new Date().toISOString());
}

/** The apps signed out of from the dashboard in this auth session since `since`, and not continued to since. */
export async function appsSignedOutOfFromDashboardSince(sessionId: string, since: Date): Promise<Set<string>> {
  const { results } = await env.CORE_DB.prepare(
    "SELECT app_id AS appId FROM confirm_next_sign_in_to_app WHERE session_id = ? AND created_at > ?",
  )
    .bind(sessionId, since.toISOString())
    .all<{ appId: string }>();
  return new Set(results.map(({ appId }) => appId));
}

/**
 * Uses up any code issued to `appId` in this auth session and not yet redeemed, so one issued just before the person
 * signed out of the app can't start a new app session after it.
 */
export function retireUnredeemedCodes(sessionId: string, appId: string): D1PreparedStatement {
  return env.CORE_DB.prepare(
    "UPDATE authorization_codes SET used = 1 WHERE session_id = ? AND app_id = ? AND used = 0",
  ).bind(sessionId, appId);
}

/**
 * Marks the auth session `appId`'s app session `appSessionId` came from, as the app signs the person out, so the next
 * app sign-in in that browser asks "Continue as …? / Not you?" (PLAN 1.2). Even if the app session was already revoked
 * (say, by reuse detection while the app still showed the person signed in), since the person is still signing out.
 */
export function confirmNextAppSignInAfterSigningOutOf(appSessionId: string, appId: string): D1PreparedStatement {
  return env.CORE_DB.prepare(
    `UPDATE sessions SET confirm_next_app_sign_in = 1
     WHERE id = (SELECT session_id FROM app_sessions WHERE id = ? AND app_id = ?)`,
  ).bind(appSessionId, appId);
}

/**
 * Records that the account is using the app, for "Last used" on the dashboard: the app's server has just refreshed its
 * app session, which it does at most every 15 minutes while someone is using it. Best-effort: the refresh has already
 * replaced the app's refresh token, and failing it now over a dashboard label could sign the person out of the app.
 */
export async function recordAppUse(app: RegisteredApp, accountId: string): Promise<void> {
  try {
    await env.CORE_DB.prepare("UPDATE app_usage SET last_used_at = ? WHERE account_id = ? AND app_id = ?")
      .bind(new Date().toISOString(), accountId, app.id)
      .run();
  } catch (error) {
    console.warn(`Couldn't record that ${app.id} was used`, error instanceof Error ? error.message : String(error));
  }
}

/**
 * Signs the session's account in to the app: records that it uses the app, issues a one-time code (stored hashed, for
 * 60 seconds) and clears any "Not you?" mark on the session, and the dashboard's for this app, in one write that also
 * clears out long-expired codes.
 * Returns the app's callback with the code and the app's `state`.
 */
export async function continueToApp(session: SignedInSession, request: AuthorizeRequest): Promise<string> {
  const code = newToken();
  const now = new Date();
  const expiresAt = new Date(now.getTime() + AUTHORIZATION_CODE_LIFETIME_SECONDS * 1000);
  const longExpired = new Date(now.getTime() - EXPIRED_CODE_RETENTION_SECONDS * 1000);
  await env.CORE_DB.batch([
    env.CORE_DB.prepare("DELETE FROM authorization_codes WHERE expires_at <= ?").bind(longExpired.toISOString()),
    env.CORE_DB.prepare(
      `INSERT INTO app_usage (account_id, app_id, first_signed_in_at, last_signed_in_at, last_used_at)
       VALUES (?1, ?2, ?3, ?3, ?3)
       ON CONFLICT (account_id, app_id) DO UPDATE
       SET last_signed_in_at = excluded.last_signed_in_at, last_used_at = excluded.last_used_at`,
    ).bind(session.accountId, request.app.id, now.toISOString()),
    env.CORE_DB.prepare("UPDATE sessions SET confirm_next_app_sign_in = 0 WHERE id = ?").bind(session.sessionId),
    env.CORE_DB.prepare("DELETE FROM confirm_next_sign_in_to_app WHERE session_id = ? AND app_id = ?").bind(
      session.sessionId,
      request.app.id,
    ),
    env.CORE_DB.prepare(
      `INSERT INTO authorization_codes (id, code_hash, app_id, account_id, session_id, redirect_uri, code_challenge,
                                        nonce, created_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(
      newUlid(),
      await sha256Hex(code),
      request.app.id,
      session.accountId,
      session.sessionId,
      request.redirectUri,
      request.codeChallenge,
      request.nonce,
      now.toISOString(),
      expiresAt.toISOString(),
    ),
  ]);
  return urlWithParameters(request.redirectUri, { code, state: request.state });
}
