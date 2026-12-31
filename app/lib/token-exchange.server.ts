import { env } from "cloudflare:workers";

import type { RegisteredApp } from "~/apps";

import { refreshAppSession, revokeAppSessionStartedBy, startAppSession } from "./app-sessions.server";
import { mayUseApp } from "./app-sign-ins.server";
import { issueAppTokens, issuerOf, TOKEN_LIFETIME_SECONDS } from "./app-tokens.server";
import { isSupportedScope } from "./authorize-request.server";
import { oauthErrorResponse } from "./oauth-errors.server";
import { liveSession, type SignedInSession } from "./sessions.server";
import { jwtSigner } from "./signing-keys.server";
import { sha256Base64Url, sha256Hex, tokensMatch } from "./tokens.server";

/** RFC 7636: 43 to 128 unreserved characters. */
const CODE_VERIFIER_PATTERN = /^[A-Za-z0-9._~-]{43,128}$/;

/** What a grant signs the app in with: the auth session, the app's `nonce` (if any) and the app session's token. */
interface Grant {
  session: SignedInSession;
  nonce: string | null;
  refreshToken: string;
}

/**
 * /token (PLAN 1.2 step 6), for an authenticated app's server: redeems an authorization code, or refreshes its app
 * session with a refresh token. Either way it returns an ID token, an access token for /userinfo and a refresh token.
 */
export async function respondToTokenRequest(
  request: Request,
  form: URLSearchParams,
  app: RegisteredApp,
): Promise<Response> {
  const grantType = form.get("grant_type");
  if (!grantType) {
    return oauthErrorResponse("invalid_request", "grant_type is required");
  }
  if (grantType !== "authorization_code" && grantType !== "refresh_token") {
    return oauthErrorResponse("unsupported_grant_type", "Only authorization_code and refresh_token are supported");
  }
  // Before taking the code or refresh token, so a missing key doesn't use it up.
  const signer = await jwtSigner();
  if (!signer) return oauthErrorResponse("server_error", "Sign-in isn't available yet", 503);
  const grant =
    grantType === "authorization_code" ? await exchangeAuthorizationCode(form, app) : await refresh(form, app);
  if ("refusal" in grant) return grant.refusal;

  const { idToken, accessToken } = await issueAppTokens(signer, {
    issuer: issuerOf(request),
    appId: app.id,
    session: grant.session,
    nonce: grant.nonce,
  });
  return Response.json(
    {
      access_token: accessToken,
      token_type: "Bearer",
      expires_in: TOKEN_LIFETIME_SECONDS,
      id_token: idToken,
      refresh_token: grant.refreshToken,
    },
    { headers: { "Cache-Control": "no-store", Pragma: "no-cache" } },
  );
}

/**
 * Redeems an authorization code: takes it once, checks it was issued to this app for this callback with this PKCE
 * verifier in an auth session that's still live, and starts an app session in that auth session.
 */
async function exchangeAuthorizationCode(
  form: URLSearchParams,
  app: RegisteredApp,
): Promise<Grant | { refusal: Response }> {
  const codeRequest = checkCodeRequest(form);
  if ("refusal" in codeRequest) return codeRequest;
  const redeemed = await redeemCode(codeRequest.code, app);
  if (!redeemed || !(await codeWasIssuedFor(redeemed, app, codeRequest))) {
    return { refusal: invalidGrant("The code is invalid, expired, used, or wasn't issued for this request") };
  }
  const session = await liveSession(redeemed.sessionId, redeemed.accountId);
  if (!session) return { refusal: invalidGrant("The person has signed out since this code was issued") };
  if (!(await mayUseApp(app, session.accountId))) {
    return { refusal: invalidGrant("This account no longer has access to this app") };
  }
  return { session, nonce: redeemed.nonce, refreshToken: await startAppSession(app, session, codeRequest.code) };
}

/** Refreshes the app session the refresh token was issued in, which checks again that the person may stay signed in. */
async function refresh(form: URLSearchParams, app: RegisteredApp): Promise<Grant | { refusal: Response }> {
  const refreshToken = form.get("refresh_token");
  if (!refreshToken) {
    return { refusal: oauthErrorResponse("invalid_request", "refresh_token is required") };
  }
  const scope = form.get("scope");
  if (scope !== null && !isSupportedScope(scope)) {
    return { refusal: oauthErrorResponse("invalid_scope", "scope must include openid, and may add email and profile") };
  }
  const refreshed = await refreshAppSession(refreshToken, app);
  if (!refreshed) {
    return { refusal: invalidGrant("The refresh token is invalid, expired or used, or the person has signed out") };
  }
  return { ...refreshed, nonce: null };
}

function invalidGrant(description: string): Response {
  return oauthErrorResponse("invalid_grant", description);
}

interface CodeRequest {
  code: string;
  redirectUri: string;
  codeVerifier: string;
}

function checkCodeRequest(form: URLSearchParams): CodeRequest | { refusal: Response } {
  const code = form.get("code");
  const redirectUri = form.get("redirect_uri");
  const codeVerifier = form.get("code_verifier");
  if (!code || !redirectUri || !codeVerifier) {
    return { refusal: oauthErrorResponse("invalid_request", "code, redirect_uri and code_verifier are required") };
  }
  if (!CODE_VERIFIER_PATTERN.test(codeVerifier)) {
    return { refusal: oauthErrorResponse("invalid_request", "code_verifier isn't valid") };
  }
  return { code, redirectUri, codeVerifier };
}

interface RedeemedCode {
  appId: string;
  accountId: string;
  sessionId: string;
  redirectUri: string;
  codeChallenge: string;
  nonce: string | null;
}

/**
 * Takes the code, once: one atomic update that marks it used only if it's unused and unexpired, on D1's primary. A
 * replayed code finds nothing, and revokes the app session `app` started with it.
 */
async function redeemCode(code: string, app: RegisteredApp): Promise<RedeemedCode | null> {
  const redeemed = await env.CORE_DB.prepare(
    `UPDATE authorization_codes SET used = 1 WHERE code_hash = ? AND used = 0 AND expires_at > ?
     RETURNING app_id AS appId, account_id AS accountId, session_id AS sessionId, redirect_uri AS redirectUri,
               code_challenge AS codeChallenge, nonce`,
  )
    .bind(await sha256Hex(code), new Date().toISOString())
    .first<RedeemedCode>();
  if (!redeemed) await revokeAppSessionStartedBy(code, app.id);
  return redeemed;
}

/** Whether the code went to this app, for this exact callback, with the challenge this verifier makes (S256). */
async function codeWasIssuedFor(redeemed: RedeemedCode, app: RegisteredApp, request: CodeRequest): Promise<boolean> {
  if (redeemed.appId !== app.id || redeemed.redirectUri !== request.redirectUri) return false;
  return tokensMatch(redeemed.codeChallenge, await sha256Base64Url(request.codeVerifier));
}
