import { env } from "cloudflare:workers";

import { clearedHostCookie, hostCookie, readCookie, SIGN_IN_COOKIE } from "./cookies.server";
import { isWellFormedToken, newToken, sha256Hex } from "./tokens.server";
import { newUlid } from "./ulid.server";

/** How long a person has to finish signing in with Google or Microsoft. */
const PENDING_SIGN_IN_LIFETIME_SECONDS = 10 * 60;

export const clearedSignInCookie = clearedHostCookie(SIGN_IN_COOKIE);

/**
 * Records a sign-in in progress, bound to this browser by the returned __Host-qf_sign_in cookie, and clears out
 * abandoned ones. `state` and the PKCE `codeVerifier` are for the WorkOS leg.
 */
export async function beginPendingSignIn({ state, codeVerifier }: { state: string; codeVerifier: string }) {
  const token = newToken();
  const now = new Date();
  const expiresAt = new Date(now.getTime() + PENDING_SIGN_IN_LIFETIME_SECONDS * 1000);
  await env.CORE_DB.batch([
    env.CORE_DB.prepare("DELETE FROM pending_sign_ins WHERE expires_at <= ?").bind(now.toISOString()),
    env.CORE_DB.prepare(
      `INSERT INTO pending_sign_ins (id, token_hash, state_hash, code_verifier, created_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ).bind(
      newUlid(),
      await sha256Hex(token),
      await sha256Hex(state),
      codeVerifier,
      now.toISOString(),
      expiresAt.toISOString(),
    ),
  ]);
  return hostCookie(SIGN_IN_COOKIE, token, PENDING_SIGN_IN_LIFETIME_SECONDS);
}

/**
 * Takes this browser's sign-in in progress, if it was started with this `state`, deleting it so it can be used only
 * once, and returns its PKCE verifier if it hasn't expired. Anything else (no cookie, no such sign-in, another
 * sign-in's state, expired) is null: the callback didn't come from a sign-in this browser started. A callback with the
 * wrong state leaves the browser's real sign-in alone.
 */
export async function takePendingSignIn(
  request: Request,
  state: string | null,
): Promise<{ codeVerifier: string } | null> {
  const token = readCookie(request, SIGN_IN_COOKIE);
  if (!isWellFormedToken(token) || !state) return null;
  const pending = await env.CORE_DB.prepare(
    "DELETE FROM pending_sign_ins WHERE token_hash = ? AND state_hash = ? RETURNING code_verifier, expires_at",
  )
    .bind(await sha256Hex(token), await sha256Hex(state))
    .first<{ code_verifier: string; expires_at: string }>();
  if (!pending || pending.expires_at <= new Date().toISOString()) return null;
  return { codeVerifier: pending.code_verifier };
}
