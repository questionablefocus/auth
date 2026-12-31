import { env } from "cloudflare:workers";

import { clearedHostCookie, hostCookie, readCookie, SIGN_IN_COOKIE } from "./cookies.server";
import { isSignInProvider, type SignInProvider } from "./sign-in-providers";
import { isWellFormedToken, newToken, sha256Hex } from "./tokens.server";
import { newUlid } from "./ulid.server";

/** How long a person has to finish each step of signing in: at the provider, or entering an emailed code. */
const PENDING_SIGN_IN_LIFETIME_SECONDS = 10 * 60;

export const clearedSignInCookie = clearedHostCookie(SIGN_IN_COOKIE);

/** Common to every step: which provider it's with, and the query of the app sign-in it will resume, if any. */
interface SignInInProgress {
  provider: SignInProvider;
  appSignInQuery: string | null;
}

/** On its way to the provider, through WorkOS. */
export interface SignInAtProvider extends SignInInProgress {
  codeVerifier: string;
}

/** Waiting for the code WorkOS emailed (`email_verification_required`). */
export interface SignInAwaitingEmailCode extends SignInInProgress {
  id: string;
  pendingAuthenticationToken: string;
  email: string;
}

/** A row of pending_sign_ins: exactly one step's fields are filled (the table checks it). */
interface PendingSignInRow extends SignInInProgress {
  stateHash: string | null;
  codeVerifier: string | null;
  pendingAuthenticationToken: string | null;
  email: string | null;
}

/**
 * Records a sign-in on its way to the provider, bound to this browser by the returned __Host-qf_sign_in cookie.
 * `state` and the PKCE `codeVerifier` are for the WorkOS leg; `appSignInQuery` is the app sign-in it resumes.
 * Any previous pending sign-in held by this browser's cookie is cleared in the same write.
 */
export async function beginPendingSignIn(
  request: Request,
  { provider, state, codeVerifier, appSignInQuery }: SignInAtProvider & { state: string },
): Promise<string> {
  return recordPendingSignIn(
    {
      provider,
      appSignInQuery,
      stateHash: await sha256Hex(state),
      codeVerifier,
      pendingAuthenticationToken: null,
      email: null,
    },
    readCookie(request, SIGN_IN_COOKIE),
  );
}

/**
 * Pauses a sign-in until the person enters the code WorkOS emailed them. WorkOS's pending authentication token stays
 * here, never in a URL, found by the returned __Host-qf_sign_in cookie.
 */
export async function pauseSignInForEmailCode(paused: Omit<SignInAwaitingEmailCode, "id">): Promise<string> {
  return recordPendingSignIn({ ...paused, stateHash: null, codeVerifier: null });
}

export type TakenPendingSignIn =
  | { status: "found"; pending: SignInAtProvider }
  | { status: "expired"; appSignInQuery: string | null }
  | { status: "missing" };

/**
 * Takes this browser's sign-in at the provider, if it was started with this `state`, deleting it so it can be used
 * only once. A matched row past its expiry returns `expired` with its `appSignInQuery` so the caller can clear the
 * stale cookie and preserve the app sign-in on "Try again". A callback with the wrong state leaves the browser's real
 * sign-in alone and returns `missing`.
 */
export async function takePendingSignIn(request: Request, state: string | null): Promise<TakenPendingSignIn> {
  const token = readCookie(request, SIGN_IN_COOKIE);
  if (!isWellFormedToken(token) || !state) return { status: "missing" };
  const pending = await env.CORE_DB.prepare(
    `DELETE FROM pending_sign_ins WHERE token_hash = ? AND state_hash = ?
     RETURNING provider, code_verifier AS codeVerifier, authorize_request AS appSignInQuery, expires_at AS expiresAt`,
  )
    .bind(await sha256Hex(token), await sha256Hex(state))
    .first<SignInAtProvider & { expiresAt: string }>();
  if (!pending || !isSignInProvider(pending.provider)) return { status: "missing" };
  if (pending.expiresAt <= new Date().toISOString()) {
    return { status: "expired", appSignInQuery: pending.appSignInQuery };
  }
  return {
    status: "found",
    pending: { provider: pending.provider, codeVerifier: pending.codeVerifier, appSignInQuery: pending.appSignInQuery },
  };
}

/** This browser's sign-in waiting for an emailed code, if it has one that hasn't expired. */
export async function findSignInAwaitingEmailCode(request: Request): Promise<SignInAwaitingEmailCode | null> {
  const token = readCookie(request, SIGN_IN_COOKIE);
  if (!isWellFormedToken(token)) return null;
  const pending = await env.CORE_DB.prepare(
    `SELECT id, provider, pending_authentication_token AS pendingAuthenticationToken, email,
            authorize_request AS appSignInQuery
     FROM pending_sign_ins WHERE token_hash = ? AND pending_authentication_token IS NOT NULL AND expires_at > ?`,
  )
    .bind(await sha256Hex(token), new Date().toISOString())
    .first<SignInAwaitingEmailCode>();
  return pending && isSignInProvider(pending.provider) ? pending : null;
}

export async function deletePendingSignIn(id: string): Promise<void> {
  await env.CORE_DB.prepare("DELETE FROM pending_sign_ins WHERE id = ?").bind(id).run();
}

/** Inserts a sign-in in progress, clears out abandoned ones, and returns the cookie that finds it. */
async function recordPendingSignIn(row: PendingSignInRow, previousToken?: string): Promise<string> {
  const token = newToken();
  const now = new Date();
  const expiresAt = new Date(now.getTime() + PENDING_SIGN_IN_LIFETIME_SECONDS * 1000);
  const statements: D1PreparedStatement[] = [
    env.CORE_DB.prepare("DELETE FROM pending_sign_ins WHERE expires_at <= ?").bind(now.toISOString()),
  ];
  if (isWellFormedToken(previousToken)) {
    statements.push(
      env.CORE_DB.prepare("DELETE FROM pending_sign_ins WHERE token_hash = ?").bind(await sha256Hex(previousToken)),
    );
  }
  statements.push(
    env.CORE_DB.prepare(
      `INSERT INTO pending_sign_ins (id, token_hash, provider, state_hash, code_verifier, pending_authentication_token,
                                     email, authorize_request, created_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(
      newUlid(),
      await sha256Hex(token),
      row.provider,
      row.stateHash,
      row.codeVerifier,
      row.pendingAuthenticationToken,
      row.email,
      row.appSignInQuery,
      now.toISOString(),
      expiresAt.toISOString(),
    ),
  );
  await env.CORE_DB.batch(statements);
  return hostCookie(SIGN_IN_COOKIE, token, PENDING_SIGN_IN_LIFETIME_SECONDS);
}
