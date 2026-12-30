import { env } from "cloudflare:workers";

import { clearedHostCookie, hostCookie, readCookie, SESSION_COOKIE } from "./cookies.server";
import { isWellFormedToken, newToken, sha256Hex } from "./tokens.server";
import { newUlid } from "./ulid.server";

/** Signed in on the auth service for 400 days, the browser cookie maximum (PLAN Q5). */
const SESSION_LIFETIME_SECONDS = 400 * 24 * 60 * 60;

export interface SignedInAccount {
  email: string;
  name: string | null;
  pictureUrl: string | null;
}

/**
 * Starts a new session for the account and returns its cookie. Always a new token, never an existing one, so a
 * session ID planted in a browser before sign-in is worthless after it (no session fixation).
 */
export async function startSession(accountId: string, workosSessionId: string | null): Promise<string> {
  const token = newToken();
  const now = new Date();
  const expiresAt = new Date(now.getTime() + SESSION_LIFETIME_SECONDS * 1000);
  await env.CORE_DB.prepare(
    `INSERT INTO sessions (id, token_hash, account_id, workos_session_id, created_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  )
    .bind(newUlid(), await sha256Hex(token), accountId, workosSessionId, now.toISOString(), expiresAt.toISOString())
    .run();
  return hostCookie(SESSION_COOKIE, token, SESSION_LIFETIME_SECONDS);
}

/** The account signed in with this request's session cookie, if its session is live (not revoked or expired). */
export async function signedInAccount(request: Request): Promise<SignedInAccount | null> {
  const token = readCookie(request, SESSION_COOKIE);
  if (!isWellFormedToken(token)) return null;
  return env.CORE_DB.prepare(
    `SELECT accounts.email, accounts.name, accounts.picture_url AS pictureUrl
     FROM sessions JOIN accounts ON accounts.id = sessions.account_id
     WHERE sessions.token_hash = ? AND sessions.revoked_at IS NULL AND sessions.expires_at > ?`,
  )
    .bind(await sha256Hex(token), new Date().toISOString())
    .first<SignedInAccount>();
}

export const clearedSessionCookie = clearedHostCookie(SESSION_COOKIE);

/**
 * Revokes the live session in this request's cookie, if there is one, and returns the WorkOS session it started with
 * (null when there was none to revoke). The caller clears the cookie.
 */
export async function revokeSessionInCookie(request: Request): Promise<{ workosSessionId: string | null } | null> {
  const token = readCookie(request, SESSION_COOKIE);
  if (!isWellFormedToken(token)) return null;
  return env.CORE_DB.prepare(
    `UPDATE sessions SET revoked_at = ? WHERE token_hash = ? AND revoked_at IS NULL
     RETURNING workos_session_id AS workosSessionId`,
  )
    .bind(new Date().toISOString(), await sha256Hex(token))
    .first<{ workosSessionId: string | null }>();
}
