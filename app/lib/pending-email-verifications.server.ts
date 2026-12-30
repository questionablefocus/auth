import { env } from "cloudflare:workers";

import { hostCookie, readCookie, SIGN_IN_COOKIE } from "./cookies.server";
import { isWellFormedToken, newToken, sha256Hex } from "./tokens.server";
import { newUlid } from "./ulid.server";

/** How long a person has to enter the emailed code, as long as WorkOS keeps the code. */
const PENDING_EMAIL_VERIFICATION_LIFETIME_SECONDS = 10 * 60;

export interface PendingEmailVerification {
  id: string;
  pendingAuthenticationToken: string;
  email: string;
}

/**
 * Pauses a sign-in until the person enters the code WorkOS emailed them. WorkOS's pending authentication token stays
 * here, never in a URL, found by the returned __Host-qf_sign_in cookie. Clears out abandoned ones.
 */
export async function pauseSignInForEmailVerification({
  pendingAuthenticationToken,
  email,
}: Omit<PendingEmailVerification, "id">): Promise<string> {
  const token = newToken();
  const now = new Date();
  const expiresAt = new Date(now.getTime() + PENDING_EMAIL_VERIFICATION_LIFETIME_SECONDS * 1000);
  await env.CORE_DB.batch([
    env.CORE_DB.prepare("DELETE FROM pending_email_verifications WHERE expires_at <= ?").bind(now.toISOString()),
    env.CORE_DB.prepare(
      `INSERT INTO pending_email_verifications (id, token_hash, pending_authentication_token, email, created_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ).bind(
      newUlid(),
      await sha256Hex(token),
      pendingAuthenticationToken,
      email,
      now.toISOString(),
      expiresAt.toISOString(),
    ),
  ]);
  return hostCookie(SIGN_IN_COOKIE, token, PENDING_EMAIL_VERIFICATION_LIFETIME_SECONDS);
}

/** This browser's paused sign-in, if it has one that hasn't expired. */
export async function findPendingEmailVerification(request: Request): Promise<PendingEmailVerification | null> {
  const token = readCookie(request, SIGN_IN_COOKIE);
  if (!isWellFormedToken(token)) return null;
  return env.CORE_DB.prepare(
    `SELECT id, pending_authentication_token AS pendingAuthenticationToken, email
     FROM pending_email_verifications WHERE token_hash = ? AND expires_at > ?`,
  )
    .bind(await sha256Hex(token), new Date().toISOString())
    .first<PendingEmailVerification>();
}

export async function deletePendingEmailVerification(id: string): Promise<void> {
  await env.CORE_DB.prepare("DELETE FROM pending_email_verifications WHERE id = ?").bind(id).run();
}
