import {
  AuthenticationException,
  type AuthenticationResponse,
  BadRequestException,
  GenericServerException,
  OauthException,
} from "@workos-inc/node";
import { env } from "cloudflare:workers";
import { data, redirect } from "react-router";

import { findOrCreateAccount } from "./accounts.server";
import { signInUrl, urlAfterSignIn } from "./authorize-request.server";
import { clearedHostCookie, CSRF_COOKIE } from "./cookies.server";
import {
  beginPendingSignIn,
  clearedSignInCookie,
  deletePendingSignIn,
  findSignInAwaitingEmailCode,
  pauseSignInForEmailCode,
  type SignInAtProvider,
  takePendingSignIn,
} from "./pending-sign-ins.server";
import { replaceSession } from "./sessions.server";
import { SIGN_IN_PROBLEM_STATUS, type SignInProblem } from "./sign-in-problem";
import { SIGN_IN_PROVIDERS, type SignInProvider } from "./sign-in-providers";
import { describeError, revokeWorkOSSessionInBackground, workosSessionIdFrom } from "./sign-out.server";
import { newToken } from "./tokens.server";
import { createWorkOSClient, isWorkOSConfigured } from "./workos.server";

/**
 * Where a step of signing in leads: on to `redirectTo`, or to a page explaining the problem, whose "Try again" signs in
 * again for the same app sign-in (`appSignInQuery`, null when it didn't start from an app). Either way, `cookies` to
 * set.
 */
export type SignInStep =
  | { redirectTo: string; cookies: string[] }
  | { problem: SignInProblem; cookies: string[]; appSignInQuery: string | null };

/** The route's response to a step: a redirect, or the problem page's data with its status. */
export function respondToSignInStep(step: SignInStep) {
  const headers = new Headers(step.cookies.map((cookie) => ["Set-Cookie", cookie]));
  if ("redirectTo" in step) return redirect(step.redirectTo, { headers });
  return data(
    { problem: step.problem, retryUrl: signInUrl(step.appSignInQuery) },
    { status: SIGN_IN_PROBLEM_STATUS[step.problem], headers },
  );
}

/**
 * Starts signing in with a provider: records the sign-in against this browser and sends it to the provider, through
 * WorkOS, with the cookie that binds the sign-in to it. Signing in finishes with the app sign-in `appSignInQuery`, if
 * it came from one. Fails closed where WorkOS isn't set up.
 */
export async function startWorkOSSignIn(
  request: Request,
  provider: SignInProvider,
  appSignInQuery: string | null,
): Promise<SignInStep> {
  if (!isWorkOSConfigured(env)) return { problem: "not-configured", cookies: [], appSignInQuery };
  const workos = createWorkOSClient(env);
  const state = newToken();
  const pkce = await workos.pkce.generate();
  const authorizationUrl = workos.userManagement.getAuthorizationUrl({
    provider: SIGN_IN_PROVIDERS[provider],
    redirectUri: new URL("/callback/workos", request.url).href,
    state,
    codeChallenge: pkce.codeChallenge,
    codeChallengeMethod: "S256",
  });
  const signInCookie = await beginPendingSignIn(request, {
    provider,
    state,
    codeVerifier: pkce.codeVerifier,
    appSignInQuery,
  });
  return { redirectTo: authorizationUrl, cookies: [signInCookie] };
}

/**
 * Finishes a sign-in at /callback/workos: checks it is the one this browser started, exchanges WorkOS's code for the
 * user, finds or creates their account and starts a new session, retiring any session the browser had before.
 */
export async function finishWorkOSSignIn(request: Request): Promise<SignInStep> {
  const callback = new URL(request.url).searchParams;
  const taken = await takePendingSignIn(request, callback.get("state"));
  const cookies = taken.status === "missing" ? [] : [clearedSignInCookie];
  const appSignInQuery =
    taken.status === "found" ? taken.pending.appSignInQuery : taken.status === "expired" ? taken.appSignInQuery : null;
  const providerError = callback.get("error");
  if (providerError) {
    return { problem: providerError === "access_denied" ? "cancelled" : "provider-error", cookies, appSignInQuery };
  }
  const code = callback.get("code");
  if (taken.status !== "found" || !code) return { problem: "expired", cookies, appSignInQuery };
  const { pending } = taken;

  let authentication;
  try {
    authentication = await createWorkOSClient(env).userManagement.authenticateWithCode({
      code,
      codeVerifier: pending.codeVerifier,
    });
  } catch (error) {
    return stepAfterRefusedSignIn(error, pending, cookies);
  }
  return completeSignIn(request, authentication, pending.appSignInQuery, cookies);
}

/**
 * Where a sign-in goes when WorkOS won't finish it. Usually a problem page; but when WorkOS has emailed the person a
 * code to prove their address (`email_verification_required`), the sign-in pauses for "Check your email". Exported so
 * tests can hand it the emulator's real `email_verification_required`, which the emulator only gives password
 * sign-ins.
 */
export async function stepAfterRefusedSignIn(
  error: unknown,
  pending: SignInAtProvider,
  cookies: string[],
): Promise<SignInStep> {
  const challenge = emailCodeChallengeFrom(error);
  if (!challenge) return { problem: problemFromWorkOSError(error), cookies, appSignInQuery: pending.appSignInQuery };
  const pausedSignInCookie = await pauseSignInForEmailCode({
    ...challenge,
    provider: pending.provider,
    appSignInQuery: pending.appSignInQuery,
  });
  return { redirectTo: "/check-email", cookies: [pausedSignInCookie] };
}

/** What the "Check your email" page shows, or null when this browser has no sign-in waiting for a code. */
export async function signInAwaitingEmailCode(
  request: Request,
): Promise<{ email: string; provider: SignInProvider; retryUrl: string } | null> {
  const pending = await findSignInAwaitingEmailCode(request);
  return pending && { email: pending.email, provider: pending.provider, retryUrl: signInUrl(pending.appSignInQuery) };
}

/** Where entering an emailed code leads: a sign-in step, or the code page again with what went wrong. */
export type EmailCodeStep = SignInStep | { codeError: "wrong" | "unavailable" };

/**
 * Finishes a sign-in paused for an emailed code with the code the person entered. A wrong code can be tried again,
 * and so can one WorkOS couldn't check; one WorkOS won't take any more (expired, used or too many tries) means
 * starting the sign-in again, which emails a new one.
 */
export async function finishSignInWithEmailCode(request: Request, code: string): Promise<EmailCodeStep> {
  const pending = await findSignInAwaitingEmailCode(request);
  if (!pending) return { problem: "expired", cookies: [], appSignInQuery: null };
  // Codes are six digits. Anything else is a typo, and shouldn't use up one of WorkOS's few tries.
  if (!/^\d{6}$/.test(code)) return { codeError: "wrong" };

  let authentication;
  try {
    authentication = await createWorkOSClient(env).userManagement.authenticateWithEmailVerification({
      code,
      pendingAuthenticationToken: pending.pendingAuthenticationToken,
    });
  } catch (error) {
    const refusal = emailCodeRefusalFrom(error);
    if (refusal === "wrong") return { codeError: "wrong" };
    if (refusal === "no-longer-accepted") {
      await deletePendingSignIn(pending.id);
      return { problem: "code-expired", cookies: [clearedSignInCookie], appSignInQuery: pending.appSignInQuery };
    }
    console.error("WorkOS couldn't check an emailed code", describeError(error));
    return { codeError: "unavailable" };
  }
  await deletePendingSignIn(pending.id);
  return completeSignIn(request, authentication, pending.appSignInQuery, [clearedSignInCookie]);
}

/**
 * Signs the WorkOS user in here: finds or creates their account and starts a new session in this browser. Then on to
 * the app sign-in it paused, if any, or their account.
 */
async function completeSignIn(
  request: Request,
  authentication: AuthenticationResponse,
  appSignInQuery: string | null,
  cookies: string[],
): Promise<SignInStep> {
  const accountId = await findOrCreateAccount(authentication.user);
  const { sessionCookie, retiredWorkOSSessionId } = await replaceSession(
    request,
    accountId,
    workosSessionIdFrom(authentication.accessToken),
  );
  if (retiredWorkOSSessionId) revokeWorkOSSessionInBackground(retiredWorkOSSessionId);
  return {
    redirectTo: urlAfterSignIn(appSignInQuery),
    cookies: [...cookies, sessionCookie, clearedHostCookie(CSRF_COOKIE)],
  };
}

/** WorkOS's pending token and the address it emailed a code to, if `error` is `email_verification_required`. */
function emailCodeChallengeFrom(error: unknown): { pendingAuthenticationToken: string; email: string } | null {
  if (!(error instanceof AuthenticationException) || error.code !== "email_verification_required") return null;
  const { pendingAuthenticationToken } = error;
  const email = error.rawData?.email;
  return typeof pendingAuthenticationToken === "string" &&
    pendingAuthenticationToken.length > 0 &&
    typeof email === "string" &&
    email.length > 0
    ? { pendingAuthenticationToken, email }
    : null;
}

/**
 * How WorkOS refused an emailed code. A wrong code can be tried again; other 400/403 auth or token refusals (expired,
 * used, too many tries, invalid/expired pending token, invalid_grant, or another auth step) can't succeed by retrying
 * the same code, so the sign-in starts again. 5xx, network errors and 429 stay retryable (`null`).
 */
function emailCodeRefusalFrom(error: unknown): "wrong" | "no-longer-accepted" | null {
  if (error instanceof OauthException) {
    return error.error === "invalid_grant" ? "no-longer-accepted" : null;
  }
  if (error instanceof AuthenticationException) return "no-longer-accepted";
  if (error instanceof BadRequestException || error instanceof GenericServerException) {
    if (error.code === "invalid_one_time_code") return "wrong";
    if (error.status === 400 || error.status === 403) return "no-longer-accepted";
  }
  return null;
}

/**
 * `invalid_grant` means the code was expired, used already or didn't match the verifier: the sign-in has to start
 * again. Anything else (WorkOS down or unreachable, refusing our key, asking for a step we don't offer) can't be
 * fixed by the person, so it's logged without their details.
 */
function problemFromWorkOSError(error: unknown): SignInProblem {
  if (error instanceof OauthException && error.error === "invalid_grant") return "expired";
  console.error("WorkOS couldn't finish a sign-in", describeError(error));
  return "unavailable";
}
