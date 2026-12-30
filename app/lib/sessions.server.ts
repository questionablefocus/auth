import { env } from "cloudflare:workers";

import { clearedHostCookie, hostCookie, readCookie, SESSION_COOKIE } from "./cookies.server";
import { isWellFormedToken, newToken, sha256Hex } from "./tokens.server";
import { newUlid } from "./ulid.server";

/** Signed in on the auth service for 400 days, the browser cookie maximum (PLAN Q5). */
const SESSION_LIFETIME_SECONDS = 400 * 24 * 60 * 60;

export interface SignedInAccount {
  email: string;
  /** Whether WorkOS has confirmed the email address. */
  emailVerified: boolean;
  name: string | null;
  pictureUrl: string | null;
}

/**
 * Starts a new session for the account, in one write with revoking the session this browser had before (if any), and
 * its app sessions.
 * Always a new token, never an existing one, so a session ID planted in a browser before sign-in is worthless after
 * it (no session fixation). Returns the new session's cookie and the WorkOS session the retired one started with.
 */
export async function replaceSession(
  request: Request,
  accountId: string,
  workosSessionId: string | null,
): Promise<{ sessionCookie: string; retiredWorkOSSessionId: string | null }> {
  const token = newToken();
  const now = new Date();
  const expiresAt = new Date(now.getTime() + SESSION_LIFETIME_SECONDS * 1000);
  const startNewSession = env.CORE_DB.prepare(
    `INSERT INTO sessions (id, token_hash, account_id, workos_session_id, created_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).bind(newUlid(), await sha256Hex(token), accountId, workosSessionId, now.toISOString(), expiresAt.toISOString());
  const retireOldSession = await revokeSessionStatements(request);
  const results = await env.CORE_DB.batch<RevokedSession>([...retireOldSession, startNewSession]);
  return {
    sessionCookie: hostCookie(SESSION_COOKIE, token, SESSION_LIFETIME_SECONDS),
    retiredWorkOSSessionId: retireOldSession.length > 0 ? workosSessionIdOf(results[0]) : null,
  };
}

/** A live session (not revoked or expired) and who it signs in. */
export interface SignedInSession {
  sessionId: string;
  accountId: string;
  account: SignedInAccount;
  /** The person signed out of an app, so the next app sign-in asks "Continue as …? / Not you?" first. */
  confirmNextAppSignIn: boolean;
}

/** The session in this request's cookie, if it's live. */
export async function signedInSession(request: Request): Promise<SignedInSession | null> {
  const token = readCookie(request, SESSION_COOKIE);
  if (!isWellFormedToken(token)) return null;
  return liveSessionWhere("sessions.token_hash = ?", await sha256Hex(token));
}

/** The session `sessionId`, for `accountId`, if it's still live: a code or access token issued in it is still good. */
export async function liveSession(sessionId: string, accountId: string): Promise<SignedInSession | null> {
  return liveSessionWhere("sessions.id = ? AND accounts.id = ?", sessionId, accountId);
}

/** The one place that decides a session is live: not revoked, not expired. */
async function liveSessionWhere(condition: string, ...values: string[]): Promise<SignedInSession | null> {
  const row = await env.CORE_DB.prepare(
    `SELECT sessions.id AS sessionId, accounts.id AS accountId, accounts.email, accounts.email_verified AS emailVerified,
            accounts.name, accounts.picture_url AS pictureUrl,
            sessions.confirm_next_app_sign_in AS confirmNextAppSignIn
     FROM sessions JOIN accounts ON accounts.id = sessions.account_id
     WHERE ${condition} AND sessions.revoked_at IS NULL AND sessions.expires_at > ?`,
  )
    .bind(...values, new Date().toISOString())
    .first<
      { sessionId: string; accountId: string; emailVerified: number; confirmNextAppSignIn: number } & Omit<
        SignedInAccount,
        "emailVerified"
      >
    >();
  if (!row) return null;
  const { sessionId, accountId, email, emailVerified, name, pictureUrl, confirmNextAppSignIn } = row;
  return {
    sessionId,
    accountId,
    account: { email, emailVerified: emailVerified === 1, name, pictureUrl },
    confirmNextAppSignIn: confirmNextAppSignIn === 1,
  };
}

/** The account signed in with this request's session cookie, if its session is live. */
export async function signedInAccount(request: Request): Promise<SignedInAccount | null> {
  return (await signedInSession(request))?.account ?? null;
}

export const clearedSessionCookie = clearedHostCookie(SESSION_COOKIE);

/**
 * Revokes the live session in this request's cookie, if there is one, and every app session that came from it ("Sign
 * out of all apps"). Returns the WorkOS session it started with. The caller clears the cookie.
 */
export async function revokeSessionInCookie(request: Request): Promise<string | null> {
  const revoke = await revokeSessionStatements(request);
  if (revoke.length === 0) return null;
  return workosSessionIdOf((await env.CORE_DB.batch<RevokedSession>(revoke))[0]);
}

interface RevokedSession {
  workosSessionId: string | null;
}

/** Revoking the session in this request's cookie and its app sessions: the session's statement first. */
async function revokeSessionStatements(request: Request): Promise<D1PreparedStatement[]> {
  const token = readCookie(request, SESSION_COOKIE);
  if (!isWellFormedToken(token)) return [];
  const now = new Date().toISOString();
  const tokenHash = await sha256Hex(token);
  return [
    env.CORE_DB.prepare(
      `UPDATE sessions SET revoked_at = ? WHERE token_hash = ? AND revoked_at IS NULL
       RETURNING workos_session_id AS workosSessionId`,
    ).bind(now, tokenHash),
    env.CORE_DB.prepare(
      `UPDATE app_sessions SET revoked_at = ?
       WHERE revoked_at IS NULL AND session_id = (SELECT id FROM sessions WHERE token_hash = ?)`,
    ).bind(now, tokenHash),
  ];
}

function workosSessionIdOf(revoked: D1Result<RevokedSession> | undefined): string | null {
  return revoked?.results[0]?.workosSessionId ?? null;
}
