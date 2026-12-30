import { env } from "cloudflare:workers";

import type { RegisteredApp } from "~/apps";

import { type AuthorizeRequest, callbackRedirect } from "./authorize-request.server";
import type { SignedInSession } from "./sessions.server";
import { newToken, sha256Hex } from "./tokens.server";
import { newUlid } from "./ulid.server";

/** How long an app has to redeem a code at /token (PLAN 1.5). */
const AUTHORIZATION_CODE_LIFETIME_SECONDS = 60;
/** How long a code is kept after it expires, so a replay is still recognised as one. */
const EXPIRED_CODE_RETENTION_SECONDS = 24 * 60 * 60;

/** Q1: an open app lets every account in; an invite-only one only the accounts listed in `app_access`. */
export async function mayUseApp(app: RegisteredApp, accountId: string): Promise<boolean> {
  if (app.access === "open") return true;
  const listed = await env.CORE_DB.prepare("SELECT 1 FROM app_access WHERE app_id = ? AND account_id = ?")
    .bind(app.id, accountId)
    .first();
  return listed !== null;
}

/**
 * Q4: an account that has signed in to an app before goes straight back to it; otherwise it's asked first. So is
 * anyone who has signed out of an app since they last continued (PLAN 1.2, "Signing out").
 */
export async function mayContinueSilently(app: RegisteredApp, session: SignedInSession): Promise<boolean> {
  if (session.confirmNextAppSignIn) return false;
  const usage = await env.CORE_DB.prepare("SELECT 1 FROM app_usage WHERE account_id = ? AND app_id = ?")
    .bind(session.accountId, app.id)
    .first();
  return usage !== null;
}

/**
 * Signs the session's account in to the app: records that it uses the app, issues a one-time code (stored hashed, for
 * 60 seconds) and clears any "Not you?" mark on the session, in one write that also clears out long-expired codes. Returns the app's callback with the code and
 * the app's `state`.
 */
export async function continueToApp(session: SignedInSession, request: AuthorizeRequest): Promise<string> {
  const code = newToken();
  const now = new Date();
  const expiresAt = new Date(now.getTime() + AUTHORIZATION_CODE_LIFETIME_SECONDS * 1000);
  const longExpired = new Date(now.getTime() - EXPIRED_CODE_RETENTION_SECONDS * 1000);
  await env.CORE_DB.batch([
    env.CORE_DB.prepare("DELETE FROM authorization_codes WHERE expires_at <= ?").bind(longExpired.toISOString()),
    env.CORE_DB.prepare(
      `INSERT INTO app_usage (account_id, app_id, first_signed_in_at, last_signed_in_at) VALUES (?, ?, ?, ?)
       ON CONFLICT (account_id, app_id) DO UPDATE SET last_signed_in_at = excluded.last_signed_in_at`,
    ).bind(session.accountId, request.app.id, now.toISOString(), now.toISOString()),
    env.CORE_DB.prepare("UPDATE sessions SET confirm_next_app_sign_in = 0 WHERE id = ?").bind(session.sessionId),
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
  return callbackRedirect(request.redirectUri, { code, state: request.state });
}
