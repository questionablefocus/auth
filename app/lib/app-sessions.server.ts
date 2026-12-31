import { env } from "cloudflare:workers";

import type { RegisteredApp } from "~/apps";

import {
  confirmNextAppSignInAfterSigningOutOf,
  confirmNextSignInToApp,
  mayUseApp,
  recordAppUse,
  retireUnredeemedCodes,
} from "./app-sign-ins.server";
import { liveSession, type SignedInSession } from "./sessions.server";
import { isWellFormedToken, newToken, sealWithToken, sha256Hex, unsealWithToken } from "./tokens.server";
import { isUlid, newUlid } from "./ulid.server";

/** An app stays signed in for 30 days from its last refresh (PLAN Q5). */
const APP_SESSION_LIFETIME_SECONDS = 30 * 24 * 60 * 60;
/** How long an app session is kept after it expires, then deleted as new ones start. */
const EXPIRED_APP_SESSION_RETENTION_SECONDS = 24 * 60 * 60;
/** Two of an app's requests refreshing with the same token this close together both get the same new token. */
const CONCURRENT_REFRESH_SECONDS = 30;

/**
 * Starts an app session for a code just redeemed at /token, in the auth session the code was issued in, and returns
 * its first refresh token. Clears out long-expired app sessions in the same write.
 */
export async function startAppSession(app: RegisteredApp, session: SignedInSession, code: string): Promise<string> {
  const appSessionId = newUlid();
  const refreshToken = newRefreshToken(appSessionId);
  const now = new Date();
  const longExpired = new Date(now.getTime() - EXPIRED_APP_SESSION_RETENTION_SECONDS * 1000);
  await env.CORE_DB.batch([
    env.CORE_DB.prepare("DELETE FROM app_sessions WHERE expires_at <= ?").bind(longExpired.toISOString()),
    clearSealedSuccessorsAfterGrace(now),
    env.CORE_DB.prepare(
      `INSERT INTO app_sessions (id, app_id, account_id, session_id, authorization_code_hash, refresh_token_hash,
                                 created_at, last_refreshed_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(
      appSessionId,
      app.id,
      session.accountId,
      session.sessionId,
      await sha256Hex(code),
      await sha256Hex(refreshToken),
      now.toISOString(),
      now.toISOString(),
      expiryFrom(now),
    ),
  ]);
  return refreshToken;
}

/**
 * Refreshes `app`'s app session with `refreshToken` (PLAN 1.2, "Changes reach apps quickly"; 1.8). The current token
 * is replaced, and the session extended for 30 days; the token it just replaced, presented again within 30 seconds,
 * gets the same new token. Then it checks again that the account exists, the auth session the app session came from
 * is live and the app still allows the account (Q1). Any other token from the family (a reuse), or a failed check,
 * revokes the app session. A successful refresh counts as using the app ("Last used"). Returns the auth session and the
 * new refresh token, or null.
 */
export async function refreshAppSession(
  refreshToken: string,
  app: RegisteredApp,
): Promise<{ session: SignedInSession; refreshToken: string } | null> {
  const appSessionId = appSessionIdOf(refreshToken);
  if (!appSessionId) return null;
  const refreshed =
    (await rotate(appSessionId, app.id, refreshToken)) ?? (await concurrentRefresh(appSessionId, app.id, refreshToken));
  const session = refreshed && (await liveSession(refreshed.sessionId, refreshed.accountId));
  if (!refreshed || !session || !(await mayUseApp(app, session.accountId))) {
    await revokeAppSession(appSessionId, app.id);
    return null;
  }
  await recordAppUse(app, session.accountId);
  return { session, refreshToken: refreshed.refreshToken };
}

/**
 * Signs the person out of `appId` (RFC 7009): revokes the app session `refreshToken` was issued in, and marks the auth
 * session it came from so the next app sign-in in that browser asks "Continue as …? / Not you?" (PLAN 1.2).
 */
export async function signOutOfAppWith(refreshToken: string, appId: string): Promise<void> {
  const appSessionId = appSessionIdOf(refreshToken);
  if (!appSessionId) return;
  await env.CORE_DB.batch([
    confirmNextAppSignInAfterSigningOutOf(appSessionId, appId),
    revokeAppSessionStatement(appSessionId, appId),
  ]);
}

/**
 * Signs this browser out of `app` from the dashboard: revokes the app's app sessions that came from this auth session,
 * not other apps' or other devices', uses up any code it hasn't redeemed yet, and marks the auth session so the next
 * sign-in to `app` from this browser asks "Continue as …? / Not you?". The person stays signed in here. The app
 * notices at its next refresh.
 */
export async function signOutOfAppFromDashboard(app: RegisteredApp, session: SignedInSession): Promise<void> {
  await env.CORE_DB.batch([
    confirmNextSignInToApp(session.sessionId, app.id),
    retireUnredeemedCodes(session.sessionId, app.id),
    env.CORE_DB.prepare(
      "UPDATE app_sessions SET revoked_at = ? WHERE session_id = ? AND app_id = ? AND revoked_at IS NULL",
    ).bind(new Date().toISOString(), session.sessionId, app.id),
  ]);
}

/** The apps with a live app session (not revoked or expired) from the auth session `sessionId`. */
export async function appsSignedInFrom(sessionId: string): Promise<Set<string>> {
  const { results } = await env.CORE_DB.prepare(
    "SELECT DISTINCT app_id AS appId FROM app_sessions WHERE session_id = ? AND revoked_at IS NULL AND expires_at > ?",
  )
    .bind(sessionId, new Date().toISOString())
    .all<{ appId: string }>();
  return new Set(results.map(({ appId }) => appId));
}

/** Revokes the app session `appId` started with an authorization code it has now replayed (RFC 6749 4.1.2). */
export async function revokeAppSessionStartedBy(code: string, appId: string): Promise<void> {
  await env.CORE_DB.prepare(
    "UPDATE app_sessions SET revoked_at = ? WHERE authorization_code_hash = ? AND app_id = ? AND revoked_at IS NULL",
  )
    .bind(new Date().toISOString(), await sha256Hex(code), appId)
    .run();
}

interface RefreshedAppSession {
  accountId: string;
  sessionId: string;
  refreshToken: string;
}

/**
 * Takes the current token once, replacing it, in one atomic update on D1's primary. The new token is kept sealed with
 * the old one, for a concurrent refresh to read back.
 */
async function rotate(appSessionId: string, appId: string, refreshToken: string): Promise<RefreshedAppSession | null> {
  const successor = newRefreshToken(appSessionId);
  const now = new Date();
  const [, rotated] = await env.CORE_DB.batch<{ accountId: string; sessionId: string }>([
    clearSealedSuccessorsAfterGrace(now),
    env.CORE_DB.prepare(
      `UPDATE app_sessions
       SET refresh_token_hash = ?, previous_refresh_token_hash = refresh_token_hash, sealed_successor = ?,
           rotated_at = ?, last_refreshed_at = ?, expires_at = ?
       WHERE id = ? AND app_id = ? AND refresh_token_hash = ? AND revoked_at IS NULL AND expires_at > ?
       RETURNING account_id AS accountId, session_id AS sessionId`,
    ).bind(
      await sha256Hex(successor),
      await sealWithToken(successor, refreshToken),
      now.toISOString(),
      now.toISOString(),
      expiryFrom(now),
      appSessionId,
      appId,
      await sha256Hex(refreshToken),
      now.toISOString(),
    ),
  ]);
  const row = rotated?.results[0];
  return row ? { ...row, refreshToken: successor } : null;
}

/** The new token, for the token it replaced presented again within 30 seconds: two requests refreshing at once. */
async function concurrentRefresh(
  appSessionId: string,
  appId: string,
  refreshToken: string,
): Promise<RefreshedAppSession | null> {
  const now = new Date();
  const row = await env.CORE_DB.prepare(
    `SELECT account_id AS accountId, session_id AS sessionId, sealed_successor AS sealedSuccessor FROM app_sessions
     WHERE id = ? AND app_id = ? AND previous_refresh_token_hash = ? AND sealed_successor IS NOT NULL
       AND rotated_at > ? AND revoked_at IS NULL AND expires_at > ?`,
  )
    .bind(appSessionId, appId, await sha256Hex(refreshToken), graceStart(now), now.toISOString())
    .first<{ accountId: string; sessionId: string; sealedSuccessor: string }>();
  const successor = row && (await unsealWithToken(row.sealedSuccessor, refreshToken));
  return row && successor ? { accountId: row.accountId, sessionId: row.sessionId, refreshToken: successor } : null;
}

/**
 * Only `appId`, authenticated, can revoke its app sessions. Whichever of the family's tokens it presents, it revokes the
 * family: `/token` can't tell an old token from a made-up one with the same ID, since only the last two are kept.
 */
async function revokeAppSession(appSessionId: string, appId: string): Promise<void> {
  await revokeAppSessionStatement(appSessionId, appId).run();
}

function revokeAppSessionStatement(appSessionId: string, appId: string): D1PreparedStatement {
  return env.CORE_DB.prepare(
    "UPDATE app_sessions SET revoked_at = ? WHERE id = ? AND app_id = ? AND revoked_at IS NULL",
  ).bind(new Date().toISOString(), appSessionId, appId);
}

/** Sealed new tokens are only for the 30 seconds after a refresh, so they're cleared after that. */
function clearSealedSuccessorsAfterGrace(now: Date): D1PreparedStatement {
  return env.CORE_DB.prepare(
    "UPDATE app_sessions SET sealed_successor = NULL WHERE sealed_successor IS NOT NULL AND rotated_at <= ?",
  ).bind(graceStart(now));
}

/** `<app session ID>.<256-bit secret>`: the ID names the token's family, so even a retired token finds it. */
function newRefreshToken(appSessionId: string): string {
  return `${appSessionId}.${newToken()}`;
}

function appSessionIdOf(refreshToken: string): string | null {
  const [appSessionId = "", secret, ...rest] = refreshToken.split(".");
  return isUlid(appSessionId) && isWellFormedToken(secret) && rest.length === 0 ? appSessionId : null;
}

function graceStart(now: Date): string {
  return new Date(now.getTime() - CONCURRENT_REFRESH_SECONDS * 1000).toISOString();
}

function expiryFrom(now: Date): string {
  return new Date(now.getTime() + APP_SESSION_LIFETIME_SECONDS * 1000).toISOString();
}
