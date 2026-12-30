import { env } from "cloudflare:workers";

import type { RegisteredApp } from "~/apps";

import {
  refreshAppSession,
  revokeAppSession,
  revokeAppSessionFromReplayedCode,
  startAppSession,
} from "./app-sessions.server";
import { mayUseApp } from "./app-sign-ins.server";
import { issueAppTokens, issuerOf, TOKEN_LIFETIME_SECONDS } from "./app-tokens.server";
import { isSupportedScope } from "./authorize-request.server";
import { authenticatedAppRequest, oauthError } from "./client-authentication.server";
import { liveSession, type SignedInSession } from "./sessions.server";
import { type JwtSigner, jwtSigner } from "./signing-keys.server";
import { base64Url, sha256Hex, tokensMatch } from "./tokens.server";

/** RFC 7636: 43 to 128 unreserved characters. */
const CODE_VERIFIER_PATTERN = /^[A-Za-z0-9._~-]{43,128}$/;

/**
 * /token (PLAN 1.2 step 6): an authenticated app's server redeems an authorization code, or refreshes its app session
 * with a refresh token. Either way it gets an ID token, an access token for /userinfo and a new refresh token.
 */
export async function respondToTokenRequest(request: Request): Promise<Response> {
  const appRequest = await authenticatedAppRequest(request);
  if ("refusal" in appRequest) return appRequest.refusal;
  const { form, app } = appRequest;
  const grantType = form.get("grant_type");
  if (grantType !== "authorization_code" && grantType !== "refresh_token") {
    return oauthError("unsupported_grant_type", "Only authorization_code and refresh_token are supported");
  }
  // Before taking the code or refresh token, so a missing key doesn't use it up.
  const signer = await jwtSigner();
  if (!signer) return oauthError("server_error", "Sign-in isn't available yet", 503);
  const tokenRequest = { request, form, app, signer };
  return grantType === "authorization_code" ? exchangeAuthorizationCode(tokenRequest) : refresh(tokenRequest);
}

interface TokenRequest {
  request: Request;
  form: FormData;
  app: RegisteredApp;
  signer: JwtSigner;
}

/**
 * Redeems an authorization code: takes it once, checks it was issued to this app for this callback with this PKCE
 * verifier in an auth session that's still live, and starts an app session in that auth session.
 */
async function exchangeAuthorizationCode({ request, form, app, signer }: TokenRequest): Promise<Response> {
  const codeRequest = checkCodeRequest(form);
  if ("refusal" in codeRequest) return codeRequest.refusal;
  const redeemed = await redeemCode(codeRequest.code);
  if (!redeemed) {
    await revokeAppSessionFromReplayedCode(codeRequest.code, app.id);
    return invalidGrant("The code is invalid, expired, used, or wasn't issued for this request");
  }
  if (!(await codeWasIssuedFor(redeemed, app, codeRequest))) {
    return invalidGrant("The code is invalid, expired, used, or wasn't issued for this request");
  }
  const session = await liveSession(redeemed.sessionId, redeemed.accountId);
  if (!session) return invalidGrant("The person has signed out since this code was issued");
  const refreshToken = await startAppSession({
    appId: app.id,
    accountId: session.accountId,
    sessionId: session.sessionId,
    authorizationCodeId: redeemed.id,
  });
  return tokenResponse({ request, app, signer, session, nonce: redeemed.nonce, refreshToken });
}

/**
 * Refreshes an app session (PLAN 1.2, "Changes reach apps quickly"): replaces the refresh token, then checks again that
 * the account still exists, the auth session the app session came from is still live, and the app still allows the
 * account (Q1). If any of them fails, the app session is revoked.
 */
async function refresh({ request, form, app, signer }: TokenRequest): Promise<Response> {
  const presented = form.get("refresh_token");
  if (typeof presented !== "string") return oauthError("invalid_request", "refresh_token is required");
  const scope = form.get("scope");
  if (scope !== null && (typeof scope !== "string" || !isSupportedScope(scope))) {
    return oauthError("invalid_scope", "scope may only be openid, email and profile");
  }
  const refreshed = await refreshAppSession(presented, app.id);
  if (!refreshed) return invalidGrant("The refresh token is invalid, expired, revoked or was used already");
  const session = await liveSession(refreshed.sessionId, refreshed.accountId);
  if (!session || !(await mayUseApp(app, session.accountId))) {
    await revokeAppSession(refreshed.appSessionId);
    return invalidGrant("The person has signed out, or may no longer use this app");
  }
  return tokenResponse({ request, app, signer, session, nonce: null, refreshToken: refreshed.refreshToken });
}

/** The tokens for a sign-in to `app` in `session`, as /token returns them (RFC 6749 5.1). */
async function tokenResponse({
  request,
  app,
  signer,
  session,
  nonce,
  refreshToken,
}: {
  request: Request;
  app: RegisteredApp;
  signer: JwtSigner;
  session: SignedInSession;
  nonce: string | null;
  refreshToken: string;
}): Promise<Response> {
  const { idToken, accessToken } = await issueAppTokens(signer, {
    issuer: issuerOf(request),
    appId: app.id,
    session,
    nonce,
  });
  return Response.json(
    {
      access_token: accessToken,
      token_type: "Bearer",
      expires_in: TOKEN_LIFETIME_SECONDS,
      id_token: idToken,
      refresh_token: refreshToken,
    },
    { headers: { "Cache-Control": "no-store", Pragma: "no-cache" } },
  );
}

function invalidGrant(description: string): Response {
  return oauthError("invalid_grant", description);
}

interface CodeRequest {
  code: string;
  redirectUri: string;
  codeVerifier: string;
}

function checkCodeRequest(form: FormData): CodeRequest | { refusal: Response } {
  const code = form.get("code");
  const redirectUri = form.get("redirect_uri");
  const codeVerifier = form.get("code_verifier");
  if (typeof code !== "string" || typeof redirectUri !== "string" || typeof codeVerifier !== "string") {
    return { refusal: oauthError("invalid_request", "code, redirect_uri and code_verifier are required") };
  }
  if (!CODE_VERIFIER_PATTERN.test(codeVerifier)) {
    return { refusal: oauthError("invalid_request", "code_verifier isn't valid") };
  }
  return { code, redirectUri, codeVerifier };
}

interface RedeemedCode {
  id: string;
  appId: string;
  accountId: string;
  sessionId: string;
  redirectUri: string;
  codeChallenge: string;
  nonce: string | null;
}

/**
 * Takes the code, once: one atomic update that marks it used only if it's unused and unexpired, on D1's primary. A
 * replayed code finds nothing (and the app session it started is revoked).
 */
async function redeemCode(code: string): Promise<RedeemedCode | null> {
  return env.CORE_DB.prepare(
    `UPDATE authorization_codes SET used = 1 WHERE code_hash = ? AND used = 0 AND expires_at > ?
     RETURNING id, app_id AS appId, account_id AS accountId, session_id AS sessionId, redirect_uri AS redirectUri,
               code_challenge AS codeChallenge, nonce`,
  )
    .bind(await sha256Hex(code), new Date().toISOString())
    .first<RedeemedCode>();
}

/** Whether the code went to this app, for this exact callback, with the challenge this verifier makes (S256). */
async function codeWasIssuedFor(redeemed: RedeemedCode, app: RegisteredApp, request: CodeRequest): Promise<boolean> {
  if (redeemed.appId !== app.id || redeemed.redirectUri !== request.redirectUri) return false;
  const challenge = base64Url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(request.codeVerifier)));
  return tokensMatch(redeemed.codeChallenge, challenge);
}
