import { env } from "cloudflare:workers";

import { base64Url, bytesFromBase64Url, newToken, sha256Hex } from "./tokens.server";
import { newUlid } from "./ulid.server";

/** An app stays signed in for 30 days from its last refresh (PLAN Q5). */
const APP_SESSION_LIFETIME_SECONDS = 30 * 24 * 60 * 60;
/** How long an app session is kept after it expires, then deleted as new ones start. */
const EXPIRED_APP_SESSION_RETENTION_SECONDS = 24 * 60 * 60;
/** Two of an app's requests refreshing with the same token this close together both get the same new token. */
const CONCURRENT_REFRESH_SECONDS = 30;
/** `<app session ID>.<256-bit secret>`: the ULID names the token's family, so even a retired token finds it. */
const REFRESH_TOKEN_PATTERN = /^([0-9A-HJKMNP-TV-Z]{26})\.[A-Za-z0-9_-]{43}$/;

/** An app session a refresh token was good for, and the refresh token that replaces it. */
export interface RefreshedAppSession {
  appSessionId: string;
  accountId: string;
  sessionId: string;
  refreshToken: string;
}

/**
 * Starts an app session for a code just redeemed at /token, in the auth session the code was issued in, and returns
 * its first refresh token. Clears out long-expired app sessions in the same write.
 */
export async function startAppSession(started: {
  appId: string;
  accountId: string;
  sessionId: string;
  authorizationCodeId: string;
}): Promise<string> {
  const appSessionId = newUlid();
  const refreshToken = newRefreshToken(appSessionId);
  const now = new Date();
  const longExpired = new Date(now.getTime() - EXPIRED_APP_SESSION_RETENTION_SECONDS * 1000);
  await env.CORE_DB.batch([
    env.CORE_DB.prepare("DELETE FROM app_sessions WHERE expires_at <= ?").bind(longExpired.toISOString()),
    env.CORE_DB.prepare(
      `INSERT INTO app_sessions (id, app_id, account_id, session_id, authorization_code_id, refresh_token_hash,
                                 created_at, last_refreshed_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(
      appSessionId,
      started.appId,
      started.accountId,
      started.sessionId,
      started.authorizationCodeId,
      await sha256Hex(refreshToken),
      now.toISOString(),
      now.toISOString(),
      expiryFrom(now),
    ),
  ]);
  return refreshToken;
}

/**
 * Refreshes `appId`'s app session with `refreshToken`, replacing the token (PLAN 1.8): the current token is taken once,
 * in one atomic update on D1's primary, which also extends the session for another 30 days. The token it replaced,
 * presented again within 30 seconds, gets the same new token back. Any other token from the family is a reuse, so the
 * family is revoked. Null when the token refreshes nothing.
 */
export async function refreshAppSession(refreshToken: string, appId: string): Promise<RefreshedAppSession | null> {
  const appSessionId = REFRESH_TOKEN_PATTERN.exec(refreshToken)?.[1];
  if (!appSessionId) return null;
  const successor = newRefreshToken(appSessionId);
  const now = new Date();
  const rotated = await env.CORE_DB.prepare(
    `UPDATE app_sessions
     SET refresh_token_hash = ?, previous_refresh_token_hash = refresh_token_hash, sealed_successor = ?,
         rotated_at = ?, last_refreshed_at = ?, expires_at = ?
     WHERE id = ? AND app_id = ? AND refresh_token_hash = ? AND revoked_at IS NULL AND expires_at > ?
     RETURNING account_id AS accountId, session_id AS sessionId`,
  )
    .bind(
      await sha256Hex(successor),
      await sealSuccessor(successor, refreshToken),
      now.toISOString(),
      now.toISOString(),
      expiryFrom(now),
      appSessionId,
      appId,
      await sha256Hex(refreshToken),
      now.toISOString(),
    )
    .first<{ accountId: string; sessionId: string }>();
  if (rotated) return { appSessionId, ...rotated, refreshToken: successor };
  return concurrentRefreshOrReuse(appSessionId, appId, refreshToken);
}

interface AppSessionRow {
  appId: string;
  accountId: string;
  sessionId: string;
  previousRefreshTokenHash: string | null;
  sealedSuccessor: string | null;
  rotatedAt: string | null;
  expiresAt: string;
  revokedAt: string | null;
}

/**
 * A token from a live family that isn't its current one: the token it just replaced, presented again by a second
 * request refreshing at the same time, gets the same new token; any other is a reuse, which revokes the family.
 */
async function concurrentRefreshOrReuse(
  appSessionId: string,
  appId: string,
  refreshToken: string,
): Promise<RefreshedAppSession | null> {
  const family = await env.CORE_DB.prepare(
    `SELECT app_id AS appId, account_id AS accountId, session_id AS sessionId,
            previous_refresh_token_hash AS previousRefreshTokenHash, sealed_successor AS sealedSuccessor,
            rotated_at AS rotatedAt, expires_at AS expiresAt, revoked_at AS revokedAt
     FROM app_sessions WHERE id = ?`,
  )
    .bind(appSessionId)
    .first<AppSessionRow>();
  const now = new Date();
  if (!family || family.appId !== appId || family.revokedAt || family.expiresAt <= now.toISOString()) return null;
  const replacedRecently =
    family.rotatedAt !== null &&
    new Date(family.rotatedAt).getTime() > now.getTime() - CONCURRENT_REFRESH_SECONDS * 1000;
  if (replacedRecently && family.previousRefreshTokenHash === (await sha256Hex(refreshToken))) {
    const successor = await unsealSuccessor(family.sealedSuccessor, refreshToken);
    if (successor)
      return { appSessionId, accountId: family.accountId, sessionId: family.sessionId, refreshToken: successor };
  }
  await revokeAppSession(appSessionId);
  return null;
}

export async function revokeAppSession(appSessionId: string): Promise<void> {
  await env.CORE_DB.prepare("UPDATE app_sessions SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL")
    .bind(new Date().toISOString(), appSessionId)
    .run();
}

/**
 * Revokes `appId`'s app session that `refreshToken` is current (or just replaced) in, as the app signing out (RFC
 * 7009). Anything else, including another app's token, revokes nothing and says nothing.
 */
export async function revokeAppSessionByRefreshToken(refreshToken: string, appId: string): Promise<void> {
  const appSessionId = REFRESH_TOKEN_PATTERN.exec(refreshToken)?.[1];
  if (!appSessionId) return;
  const tokenHash = await sha256Hex(refreshToken);
  await env.CORE_DB.prepare(
    `UPDATE app_sessions SET revoked_at = ?
     WHERE id = ? AND app_id = ? AND ? IN (refresh_token_hash, previous_refresh_token_hash) AND revoked_at IS NULL`,
  )
    .bind(new Date().toISOString(), appSessionId, appId, tokenHash)
    .run();
}

/** Revokes the app session a replayed authorization code started, if `appId` redeemed it (RFC 6749 4.1.2). */
export async function revokeAppSessionFromReplayedCode(code: string, appId: string): Promise<void> {
  await env.CORE_DB.prepare(
    `UPDATE app_sessions SET revoked_at = ?
     WHERE app_id = ? AND revoked_at IS NULL
       AND authorization_code_id IN (SELECT id FROM authorization_codes WHERE code_hash = ? AND used = 1)`,
  )
    .bind(new Date().toISOString(), appId, await sha256Hex(code))
    .run();
}

function newRefreshToken(appSessionId: string): string {
  return `${appSessionId}.${newToken()}`;
}

function expiryFrom(now: Date): string {
  return new Date(now.getTime() + APP_SESSION_LIFETIME_SECONDS * 1000).toISOString();
}

/**
 * The new refresh token, encrypted (AES-GCM) with a key derived (HKDF) from the token it replaces, so only a request
 * presenting that token can read it back. The database holds neither token, only their hashes.
 */
async function sealSuccessor(successor: string, replacedToken: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    await successorKey(replacedToken),
    new TextEncoder().encode(successor),
  );
  return `${base64Url(iv)}.${base64Url(ciphertext)}`;
}

async function unsealSuccessor(sealed: string | null, replacedToken: string): Promise<string | null> {
  const [iv, ciphertext] = (sealed ?? "").split(".").map((part) => bytesFromBase64Url(part));
  if (!iv || !ciphertext) return null;
  try {
    const plaintext = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv },
      await successorKey(replacedToken),
      ciphertext,
    );
    return new TextDecoder().decode(plaintext);
  } catch {
    return null;
  }
}

async function successorKey(replacedToken: string): Promise<CryptoKey> {
  const material = await crypto.subtle.importKey("raw", new TextEncoder().encode(replacedToken), "HKDF", false, [
    "deriveKey",
  ]);
  return crypto.subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: new Uint8Array(),
      info: new TextEncoder().encode("refresh token successor"),
    },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}
