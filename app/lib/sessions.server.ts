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
 * Starts a new session for the account, in one write with revoking the session this browser had before (if any).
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
  const nowIso = now.toISOString();
  const expiresAt = new Date(now.getTime() + SESSION_LIFETIME_SECONDS * 1000).toISOString();
  const startNewSession = env.CORE_DB.prepare(
    `INSERT INTO sessions (id, token_hash, account_id, workos_session_id, created_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).bind(newUlid(), await sha256Hex(token), accountId, workosSessionId, nowIso, expiresAt);
  const retireOldSession = await revokeSessionStatement(request, nowIso);
  const results = await env.CORE_DB.batch<RevokedSession>(
    retireOldSession ? [retireOldSession, startNewSession] : [startNewSession],
  );
  return {
    sessionCookie: hostCookie(SESSION_COOKIE, token, SESSION_LIFETIME_SECONDS),
    retiredWorkOSSessionId: retireOldSession ? workosSessionIdOf(results[0]) : null,
  };
}

/** A live session (not revoked or expired) and who it signs in. */
export interface SignedInSession {
  sessionId: string;
  accountId: string;
  account: SignedInAccount;
}

/** The session in this request's cookie, if it's live. */
export async function signedInSession(request: Request): Promise<SignedInSession | null> {
  const token = readCookie(request, SESSION_COOKIE);
  if (!isWellFormedToken(token)) return null;
  return findLiveSession({ tokenHash: await sha256Hex(token) });
}

/** The session `sessionId`, for `accountId`, if it's still live: a code or access token issued in it is still good. */
export async function liveSession(sessionId: string, accountId: string): Promise<SignedInSession | null> {
  return findLiveSession({ sessionId, accountId });
}

type LiveSessionLookup = { tokenHash: string } | { sessionId: string; accountId: string };

const LIVE_SESSION_BY_TOKEN_SQL = `SELECT sessions.id AS sessionId, accounts.id AS accountId, accounts.email,
       accounts.email_verified AS emailVerified, accounts.name, accounts.picture_url AS pictureUrl
FROM sessions JOIN accounts ON accounts.id = sessions.account_id
WHERE sessions.token_hash = ? AND sessions.revoked_at IS NULL AND sessions.expires_at > ?`;

const LIVE_SESSION_BY_ID_SQL = `SELECT sessions.id AS sessionId, accounts.id AS accountId, accounts.email,
       accounts.email_verified AS emailVerified, accounts.name, accounts.picture_url AS pictureUrl
FROM sessions JOIN accounts ON accounts.id = sessions.account_id
WHERE sessions.id = ? AND accounts.id = ? AND sessions.revoked_at IS NULL AND sessions.expires_at > ?`;

/** The one place that decides a session is live: not revoked, not expired. */
async function findLiveSession(lookup: LiveSessionLookup): Promise<SignedInSession | null> {
  const now = new Date().toISOString();
  const statement =
    "tokenHash" in lookup
      ? env.CORE_DB.prepare(LIVE_SESSION_BY_TOKEN_SQL).bind(lookup.tokenHash, now)
      : env.CORE_DB.prepare(LIVE_SESSION_BY_ID_SQL).bind(lookup.sessionId, lookup.accountId, now);
  const row = await statement.first<
    { sessionId: string; accountId: string; emailVerified: number } & Omit<SignedInAccount, "emailVerified">
  >();
  if (!row) return null;
  const { sessionId, accountId, email, emailVerified, name, pictureUrl } = row;
  return { sessionId, accountId, account: { email, emailVerified: emailVerified === 1, name, pictureUrl } };
}

/** The account signed in with this request's session cookie, if its session is live. */
export async function signedInAccount(request: Request): Promise<SignedInAccount | null> {
  return (await signedInSession(request))?.account ?? null;
}

export const clearedSessionCookie = clearedHostCookie(SESSION_COOKIE);

/**
 * Revokes the live session in this request's cookie, if there is one, and returns the WorkOS session it started with.
 * The database revokes every app session that came from it too (migration 0006). The caller clears the cookie.
 */
export async function revokeSessionInCookie(request: Request): Promise<string | null> {
  const revoke = await revokeSessionStatement(request, new Date().toISOString());
  return revoke ? workosSessionIdOf(await revoke.run<RevokedSession>()) : null;
}

interface RevokedSession {
  workosSessionId: string | null;
}

async function revokeSessionStatement(request: Request, now: string): Promise<D1PreparedStatement | null> {
  const token = readCookie(request, SESSION_COOKIE);
  if (!isWellFormedToken(token)) return null;
  return env.CORE_DB.prepare(
    `UPDATE sessions SET revoked_at = ? WHERE token_hash = ? AND revoked_at IS NULL AND expires_at > ?
     RETURNING workos_session_id AS workosSessionId`,
  ).bind(now, await sha256Hex(token), now);
}

function workosSessionIdOf(revoked: D1Result<RevokedSession> | undefined): string | null {
  return revoked?.results[0]?.workosSessionId ?? null;
}
