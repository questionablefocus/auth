import { AuthenticationException, OauthException } from "@workos-inc/node";
import { env, waitUntil } from "cloudflare:workers";

import { findOrCreateAccount } from "./accounts.server";
import { beginPendingSignIn, takePendingSignIn } from "./pending-sign-ins.server";
import { revokeSessionInCookie, startSession } from "./sessions.server";
import type { SignInProblem } from "./sign-in-problem";
import { newToken } from "./tokens.server";
import { createWorkOSClient, isWorkOSConfigured } from "./workos.server";

/** The providers on our sign-in page, by the value their button posts, and the WorkOS provider each one is. */
export const SIGN_IN_PROVIDERS = { google: "GoogleOAuth", microsoft: "MicrosoftOAuth" } as const;
export type SignInProvider = keyof typeof SIGN_IN_PROVIDERS;

/** Whether sign-in can start here. Not in production until WorkOS production is set up (PLAN A5). */
export function workosSignInIsAvailable(): boolean {
  return isWorkOSConfigured(env);
}

export function isSignInProvider(value: unknown): value is SignInProvider {
  return typeof value === "string" && Object.hasOwn(SIGN_IN_PROVIDERS, value);
}

/**
 * Starts signing in with a provider: records the sign-in against this browser and returns where to send it (the
 * provider, through WorkOS) with the cookie that binds the sign-in to it.
 */
export async function startWorkOSSignIn(
  request: Request,
  provider: SignInProvider,
): Promise<{ authorizationUrl: string; signInCookie: string }> {
  const workos = createWorkOSClient(env);
  const state = newToken();
  const pkce = await workos.pkce.generate();
  const signInCookie = await beginPendingSignIn({ state, codeVerifier: pkce.codeVerifier });
  const authorizationUrl = workos.userManagement.getAuthorizationUrl({
    provider: SIGN_IN_PROVIDERS[provider],
    redirectUri: workosCallbackUrl(request),
    state,
    codeChallenge: pkce.codeChallenge,
    codeChallengeMethod: "S256",
  });
  return { authorizationUrl, signInCookie };
}

/**
 * Finishes a sign-in at /callback/workos: checks it is the one this browser started, exchanges WorkOS's code for the
 * user, finds or creates their account and starts a new session, retiring any session the browser had before.
 */
export async function finishWorkOSSignIn(
  request: Request,
): Promise<{ sessionCookie: string } | { problem: SignInProblem }> {
  const callback = new URL(request.url).searchParams;
  const pending = await takePendingSignIn(request, callback.get("state"));
  const providerError = callback.get("error");
  if (providerError) return { problem: providerError === "access_denied" ? "cancelled" : "provider-error" };
  const code = callback.get("code");
  if (!pending || !code) return { problem: "expired" };
  if (!isWorkOSConfigured(env)) return { problem: "not-configured" };

  let authentication;
  try {
    authentication = await createWorkOSClient(env).userManagement.authenticateWithCode({
      code,
      codeVerifier: pending.codeVerifier,
    });
  } catch (error) {
    return { problem: problemFromWorkOSError(error) };
  }

  const accountId = await findOrCreateAccount(authentication.user);
  await revokeSessionInCookie(request);
  return { sessionCookie: await startSession(accountId, workosSessionIdFrom(authentication.accessToken)) };
}

/**
 * Ends the WorkOS session a sign-in started, after the response, if WorkOS still has it. Best-effort: we never refresh
 * WorkOS sessions, so it has usually expired already (PLAN 1.3).
 */
export function revokeWorkOSSessionInBackground(sessionId: string): void {
  if (!isWorkOSConfigured(env)) return;
  waitUntil(
    createWorkOSClient(env)
      .userManagement.revokeSession({ sessionId })
      .catch((error: unknown) => {
        console.warn("Couldn't revoke the WorkOS session (it has usually expired already)", describeError(error));
      }),
  );
}

/** The URL WorkOS sends people back to: this host's /callback/workos, registered with WorkOS for each environment. */
function workosCallbackUrl(request: Request): string {
  return new URL("/callback/workos", request.url).href;
}

/**
 * An OAuth error means the code was expired, used already or didn't match the verifier: the sign-in has to start
 * again. Anything else (WorkOS down, unreachable or refusing us) is our problem, logged without the person's details.
 */
function problemFromWorkOSError(error: unknown): SignInProblem {
  if (error instanceof OauthException) return "expired";
  if (error instanceof AuthenticationException) return "provider-error";
  console.error("WorkOS couldn't finish a sign-in", describeError(error));
  return "unavailable";
}

/** An error's kind and status, never its message, which can carry a person's email address. */
function describeError(error: unknown): { name: string; status?: unknown; code?: unknown } {
  if (!(error instanceof Error)) return { name: typeof error };
  const { status, code } = error as { status?: unknown; code?: unknown };
  return { name: error.name, status, code };
}

/** The WorkOS session ID (`sid`) in the access token WorkOS just gave us over TLS, so no signature check is needed. */
function workosSessionIdFrom(accessToken: string): string | null {
  try {
    const payload = accessToken.split(".")[1] ?? "";
    const claims: unknown = JSON.parse(atob(payload.replaceAll("-", "+").replaceAll("_", "/")));
    return typeof claims === "object" && claims !== null && "sid" in claims && typeof claims.sid === "string"
      ? claims.sid
      : null;
  } catch {
    return null;
  }
}
