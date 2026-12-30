import {
  AuthenticationException,
  type AuthenticationResponse,
  BadRequestException,
  GenericServerException,
  OauthException,
} from "@workos-inc/node";
import { env, waitUntil } from "cloudflare:workers";
import { data, redirect } from "react-router";

import { findOrCreateAccount } from "./accounts.server";
import { type AuthorizeRequest, pausedAuthorizeRequest, retryUrlFor, urlAfterSignIn } from "./authorize-request.server";
import {
  beginPendingSignIn,
  clearedSignInCookie,
  deletePendingSignIn,
  findSignInAwaitingEmailCode,
  pauseSignInForEmailCode,
  type SignInAtProvider,
  takePendingSignIn,
} from "./pending-sign-ins.server";
import { clearedSessionCookie, replaceSession, revokeSessionInCookie } from "./sessions.server";
import { SIGN_IN_PROBLEM_STATUS, type SignInProblem } from "./sign-in-problem";
import { SIGN_IN_PROVIDERS, type SignInProvider } from "./sign-in-providers";
import { newToken } from "./tokens.server";
import { createWorkOSClient, isWorkOSConfigured } from "./workos.server";

/**
 * Where a step of signing in leads: on to `redirectTo`, or to a page explaining the problem, whose "Try again" goes to
 * `retryUrl` (signing in again, for the same app if it started from one). Either way, `cookies` to set.
 */
export type SignInStep =
  | { redirectTo: string; cookies: string[] }
  | { problem: SignInProblem; cookies: string[]; retryUrl?: string };

/** The route's response to a step: a redirect, or the problem page's data with its status. */
export function respondToSignInStep(step: SignInStep) {
  const headers = new Headers(step.cookies.map((cookie) => ["Set-Cookie", cookie]));
  if ("redirectTo" in step) return redirect(step.redirectTo, { headers });
  return data(
    { problem: step.problem, retryUrl: step.retryUrl ?? "/sign-in" },
    { status: SIGN_IN_PROBLEM_STATUS[step.problem], headers },
  );
}

/**
 * Starts signing in with a provider: records the sign-in against this browser and sends it to the provider, through
 * WorkOS, with the cookie that binds the sign-in to it. Signing in finishes with the app sign-in `appSignIn`, if it
 * came from one. Fails closed where WorkOS isn't set up (production until A5).
 */
export async function startWorkOSSignIn(
  request: Request,
  provider: SignInProvider,
  appSignIn: AuthorizeRequest | null,
): Promise<SignInStep> {
  if (!isWorkOSConfigured(env)) return { problem: "not-configured", cookies: [] };
  const workos = createWorkOSClient(env);
  const state = newToken();
  const pkce = await workos.pkce.generate();
  const signInCookie = await beginPendingSignIn({
    provider,
    state,
    codeVerifier: pkce.codeVerifier,
    authorizeRequest: appSignIn && pausedAuthorizeRequest(appSignIn),
  });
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
  if (providerError) {
    const problem = providerError === "access_denied" ? "cancelled" : "provider-error";
    return { problem, cookies, retryUrl: retryUrlFor(pending?.authorizeRequest ?? null) };
  }
  const code = callback.get("code");
  if (!pending || !code) return { problem: "expired", cookies };

  let authentication;
  try {
    authentication = await createWorkOSClient(env).userManagement.authenticateWithCode({
      code,
      codeVerifier: pending.codeVerifier,
    });
  } catch (error) {
    return stepAfterRefusedSignIn(error, pending, cookies);
  }
  return completeSignIn(request, authentication, pending.authorizeRequest, cookies);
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
  if (!challenge) {
    return { problem: problemFromWorkOSError(error), cookies, retryUrl: retryUrlFor(pending.authorizeRequest) };
  }
  const pausedSignInCookie = await pauseSignInForEmailCode({
    ...challenge,
    provider: pending.provider,
    authorizeRequest: pending.authorizeRequest,
  });
  return { redirectTo: "/check-email", cookies: [pausedSignInCookie] };
}

/** What the "Check your email" page shows, or null when this browser has no sign-in waiting for a code. */
export async function signInAwaitingEmailCode(
  request: Request,
): Promise<{ email: string; provider: SignInProvider } | null> {
  const pending = await findSignInAwaitingEmailCode(request);
  return pending && { email: pending.email, provider: pending.provider };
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
  if (!pending) return { problem: "expired", cookies: [] };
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
      return {
        problem: "code-expired",
        cookies: [clearedSignInCookie],
        retryUrl: retryUrlFor(pending.authorizeRequest),
      };
    }
    console.error("WorkOS couldn't check an emailed code", describeError(error));
    return { codeError: "unavailable" };
  }
  await deletePendingSignIn(pending.id);
  return completeSignIn(request, authentication, pending.authorizeRequest, [clearedSignInCookie]);
}

/**
 * Signs the WorkOS user in here: finds or creates their account and starts a new session in this browser. Then on to
 * the app sign-in it paused, if any, or their account.
 */
async function completeSignIn(
  request: Request,
  authentication: AuthenticationResponse,
  pausedAppSignIn: string | null,
  cookies: string[],
): Promise<SignInStep> {
  const accountId = await findOrCreateAccount(authentication.user);
  const { sessionCookie, retiredWorkOSSessionId } = await replaceSession(
    request,
    accountId,
    workosSessionIdFrom(authentication.accessToken),
  );
  if (retiredWorkOSSessionId) revokeWorkOSSessionInBackground(retiredWorkOSSessionId);
  return { redirectTo: urlAfterSignIn(pausedAppSignIn), cookies: [...cookies, sessionCookie] };
}

/** WorkOS's pending token and the address it emailed a code to, if `error` is `email_verification_required`. */
function emailCodeChallengeFrom(error: unknown): { pendingAuthenticationToken: string; email: string } | null {
  if (!(error instanceof AuthenticationException) || error.code !== "email_verification_required") return null;
  const { pendingAuthenticationToken } = error;
  const { email } = error.rawData;
  return typeof pendingAuthenticationToken === "string" && typeof email === "string" && email
    ? { pendingAuthenticationToken, email }
    : null;
}

/** WorkOS's codes for an emailed code it won't take any more. */
const EMAIL_CODE_NO_LONGER_ACCEPTED = new Set([
  "one_time_code_expired",
  "one_time_code_previously_used",
  "one_time_code_too_many_attempts",
]);

/** How WorkOS refused an emailed code. It answers 400 with a `code`, which the SDK throws as either exception. */
function emailCodeRefusalFrom(error: unknown): "wrong" | "no-longer-accepted" | null {
  if (!(error instanceof GenericServerException || error instanceof BadRequestException)) return null;
  if (error.code === "invalid_one_time_code") return "wrong";
  return error.code && EMAIL_CODE_NO_LONGER_ACCEPTED.has(error.code) ? "no-longer-accepted" : null;
}

/**
 * Signs this browser out: revokes its session and, in the background, the WorkOS session it started. Returns the
 * cookie that clears it.
 */
export async function signOutThisBrowser(request: Request): Promise<string> {
  const workosSessionId = await revokeSessionInCookie(request);
  if (workosSessionId) revokeWorkOSSessionInBackground(workosSessionId);
  return clearedSessionCookie;
}

/**
 * Ends the WorkOS session a sign-in started, after the response, if WorkOS still has it. Best-effort: we never refresh
 * WorkOS sessions, so it has usually expired already (PLAN 1.3).
 */
function revokeWorkOSSessionInBackground(sessionId: string): void {
  const revoke = async () => createWorkOSClient(env).userManagement.revokeSession({ sessionId });
  waitUntil(
    revoke().catch((error: unknown) => {
      console.warn("Couldn't revoke the WorkOS session (it has usually expired already)", describeError(error));
    }),
  );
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
