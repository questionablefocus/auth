import { OauthException } from "@workos-inc/node";
import { env, waitUntil } from "cloudflare:workers";
import { data, redirect } from "react-router";

import { findOrCreateAccount } from "./accounts.server";
import { beginPendingSignIn, clearedSignInCookie, takePendingSignIn } from "./pending-sign-ins.server";
import { replaceSession } from "./sessions.server";
import { SIGN_IN_PROBLEM_STATUS, type SignInProblem } from "./sign-in-problem";
import { SIGN_IN_PROVIDERS, type SignInProvider } from "./sign-in-providers";
import { newToken } from "./tokens.server";
import { createWorkOSClient, isWorkOSConfigured } from "./workos.server";

/** Where a step of signing in leads: on to `redirectTo`, or to a page explaining the problem. Either way, `cookies` to set. */
type SignInStep = { redirectTo: string; cookies: string[] } | { problem: SignInProblem; cookies: string[] };

/** The route's response to a step: a redirect, or the problem page's data with its status. */
export function respondToSignInStep(step: SignInStep) {
  const headers = new Headers(step.cookies.map((cookie) => ["Set-Cookie", cookie]));
  if ("redirectTo" in step) return redirect(step.redirectTo, { headers });
  return data({ problem: step.problem }, { status: SIGN_IN_PROBLEM_STATUS[step.problem], headers });
}

/**
 * Starts signing in with a provider: records the sign-in against this browser and sends it to the provider, through
 * WorkOS, with the cookie that binds the sign-in to it. Fails closed where WorkOS isn't set up (production until A5).
 */
export async function startWorkOSSignIn(request: Request, provider: SignInProvider): Promise<SignInStep> {
  if (!isWorkOSConfigured(env)) return { problem: "not-configured", cookies: [] };
  const workos = createWorkOSClient(env);
  const state = newToken();
  const pkce = await workos.pkce.generate();
  const signInCookie = await beginPendingSignIn({ state, codeVerifier: pkce.codeVerifier });
  const authorizationUrl = workos.userManagement.getAuthorizationUrl({
    provider: SIGN_IN_PROVIDERS[provider],
    redirectUri: new URL("/callback/workos", request.url).href,
    state,
    codeChallenge: pkce.codeChallenge,
    codeChallengeMethod: "S256",
  });
  return { redirectTo: authorizationUrl, cookies: [signInCookie] };
}

/**
 * Finishes a sign-in at /callback/workos: checks it is the one this browser started, exchanges WorkOS's code for the
 * user, finds or creates their account and starts a new session, retiring any session the browser had before.
 */
export async function finishWorkOSSignIn(request: Request): Promise<SignInStep> {
  const callback = new URL(request.url).searchParams;
  const pending = await takePendingSignIn(request, callback.get("state"));
  const cookies = pending ? [clearedSignInCookie] : [];
  const providerError = callback.get("error");
  if (providerError) return { problem: providerError === "access_denied" ? "cancelled" : "provider-error", cookies };
  const code = callback.get("code");
  if (!pending || !code) return { problem: "expired", cookies };

  let authentication;
  try {
    authentication = await createWorkOSClient(env).userManagement.authenticateWithCode({
      code,
      codeVerifier: pending.codeVerifier,
    });
  } catch (error) {
    return { problem: problemFromWorkOSError(error), cookies };
  }

  const accountId = await findOrCreateAccount(authentication.user);
  const { sessionCookie, retiredWorkOSSessionId } = await replaceSession(
    request,
    accountId,
    workosSessionIdFrom(authentication.accessToken),
  );
  if (retiredWorkOSSessionId) revokeWorkOSSessionInBackground(retiredWorkOSSessionId);
  return { redirectTo: "/", cookies: [...cookies, sessionCookie] };
}

/**
 * Ends the WorkOS session a sign-in started, after the response, if WorkOS still has it. Best-effort: we never refresh
 * WorkOS sessions, so it has usually expired already (PLAN 1.3).
 */
export function revokeWorkOSSessionInBackground(sessionId: string): void {
  const revoke = async () => createWorkOSClient(env).userManagement.revokeSession({ sessionId });
  waitUntil(
    revoke().catch((error: unknown) => {
      console.warn("Couldn't revoke the WorkOS session (it has usually expired already)", describeError(error));
    }),
  );
}

/**
 * `invalid_grant` means the code was expired, used already or didn't match the verifier: the sign-in has to start
 * again. Anything else (WorkOS down or unreachable, refusing our key, asking for a step we don't offer yet) can't be
 * fixed by the person, so it's logged without their details.
 */
function problemFromWorkOSError(error: unknown): SignInProblem {
  if (error instanceof OauthException && error.error === "invalid_grant") return "expired";
  console.error("WorkOS couldn't finish a sign-in", describeError(error));
  return "unavailable";
}

/** An error's kind, status and code, never its message, which can carry a person's email address. */
function describeError(error: unknown): { name: string; status?: unknown; code?: unknown } {
  if (!(error instanceof Error)) return { name: typeof error };
  return {
    name: error.name,
    status: "status" in error ? error.status : undefined,
    code: "code" in error ? error.code : "error" in error ? error.error : undefined,
  };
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
