import { env } from "cloudflare:workers";

import { appEnvironmentFrom, findApp, type RegisteredApp } from "~/apps";

import { appSignInEnv } from "./app-sign-in-env.server";
import { issueAppTokens, issuerOf, TOKEN_LIFETIME_SECONDS } from "./app-tokens.server";
import { liveSession } from "./sessions.server";
import { jwtSigner } from "./signing-keys.server";
import { base64Url, sha256Hex, tokensMatch } from "./tokens.server";

/** RFC 7636: 43 to 128 unreserved characters. */
const CODE_VERIFIER_PATTERN = /^[A-Za-z0-9._~-]{43,128}$/;

type TokenError = "invalid_request" | "invalid_client" | "invalid_grant" | "unsupported_grant_type" | "server_error";

/** An OAuth error response (RFC 6749 5.2). A client that failed to authenticate is told how to (401). */
export function tokenError(error: TokenError, description: string, status = 400, headers: HeadersInit = {}): Response {
  const responseHeaders = new Headers(headers);
  if (error === "invalid_client") responseHeaders.set("WWW-Authenticate", 'Basic realm="auth"');
  return Response.json({ error, error_description: description }, { status, headers: responseHeaders });
}

/**
 * Redeems an authorization code (PLAN 1.2 step 6): authenticates the app, takes the code once, checks it was issued to
 * this app for this callback with this PKCE verifier in an auth session that's still live, and returns an ID token
 * and an access token for /userinfo.
 */
export async function exchangeAuthorizationCode(request: Request): Promise<Response> {
  const form = await formOf(request);
  if (!form) return tokenError("invalid_request", "Send each parameter once, as application/x-www-form-urlencoded");
  const client = await authenticateClient(request, form);
  if ("refusal" in client) return client.refusal;
  const tokenRequest = checkTokenRequest(form);
  if ("refusal" in tokenRequest) return tokenRequest.refusal;
  // Before taking the code, so a missing key doesn't use it up.
  const signer = await jwtSigner();
  if (!signer) return tokenError("server_error", "Sign-in isn't available yet", 503);

  const redeemed = await redeemCode(tokenRequest.code);
  if (!redeemed || !(await codeWasIssuedFor(redeemed, client.app, tokenRequest))) {
    return tokenError("invalid_grant", "The code is invalid, expired, used, or wasn't issued for this request");
  }
  const session = await liveSession(redeemed.sessionId, redeemed.accountId);
  if (!session) return tokenError("invalid_grant", "The person has signed out since this code was issued");

  const { idToken, accessToken } = await issueAppTokens(signer, {
    issuer: issuerOf(request),
    appId: client.app.id,
    session,
    nonce: redeemed.nonce,
  });
  return Response.json(
    { access_token: accessToken, token_type: "Bearer", expires_in: TOKEN_LIFETIME_SECONDS, id_token: idToken },
    { headers: { "Cache-Control": "no-store", Pragma: "no-cache" } },
  );
}

/** The request's form, or null if it isn't one or repeats a parameter (RFC 6749 3.2 forbids that). */
async function formOf(request: Request): Promise<FormData | null> {
  if (!request.headers.get("Content-Type")?.startsWith("application/x-www-form-urlencoded")) return null;
  try {
    const form = await request.formData();
    const names = [...form.keys()];
    return new Set(names).size === names.length ? form : null;
  } catch {
    return null;
  }
}

interface TokenRequest {
  code: string;
  redirectUri: string;
  codeVerifier: string;
}

function checkTokenRequest(form: FormData): TokenRequest | { refusal: Response } {
  if (form.get("grant_type") !== "authorization_code") {
    return { refusal: tokenError("unsupported_grant_type", "Only authorization_code is supported") };
  }
  const code = form.get("code");
  const redirectUri = form.get("redirect_uri");
  const codeVerifier = form.get("code_verifier");
  if (typeof code !== "string" || typeof redirectUri !== "string" || typeof codeVerifier !== "string") {
    return { refusal: tokenError("invalid_request", "code, redirect_uri and code_verifier are required") };
  }
  if (!CODE_VERIFIER_PATTERN.test(codeVerifier)) {
    return { refusal: tokenError("invalid_request", "code_verifier isn't valid") };
  }
  return { code, redirectUri, codeVerifier };
}

/**
 * The registered app making the request, authenticated by its client secret: HTTP Basic (`client_secret_basic`) or
 * `client_id` and `client_secret` in the form (`client_secret_post`), not both. An app whose secret isn't set here
 * can't authenticate at all.
 */
async function authenticateClient(
  request: Request,
  form: FormData,
): Promise<{ app: RegisteredApp } | { refusal: Response }> {
  const credentials = clientCredentialsOf(request, form);
  if (credentials.outcome === "conflicting") {
    return { refusal: tokenError("invalid_request", "Authenticate the client one way, naming one client") };
  }
  const app =
    credentials.outcome === "found" ? findApp(credentials.clientId, appEnvironmentFrom(env.APP_ENVIRONMENT)) : null;
  if (credentials.outcome === "missing" || !app)
    return { refusal: tokenError("invalid_client", "Unknown client", 401) };
  const expectedSecret = appSignInEnv[app.clientSecretName];
  if (!expectedSecret) {
    console.error(`${app.clientSecretName} isn't set, so ${app.id} can't sign in`);
    return { refusal: tokenError("server_error", `${app.name} can't sign in yet`, 503) };
  }
  if (!(await tokensMatch(expectedSecret, credentials.clientSecret))) {
    return { refusal: tokenError("invalid_client", "Client authentication failed", 401) };
  }
  return { app };
}

type ClientCredentials =
  | { outcome: "found"; clientId: string; clientSecret: string }
  | { outcome: "missing" }
  | { outcome: "conflicting" };

function clientCredentialsOf(request: Request, form: FormData): ClientCredentials {
  const basic = basicCredentialsOf(request.headers.get("Authorization"));
  const clientId = form.get("client_id");
  const clientSecret = form.get("client_secret");
  if (basic) {
    const namesAnotherClient = clientId !== null && clientId !== basic.clientId;
    return clientSecret !== null || namesAnotherClient ? { outcome: "conflicting" } : { outcome: "found", ...basic };
  }
  return typeof clientId === "string" && typeof clientSecret === "string"
    ? { outcome: "found", clientId, clientSecret }
    : { outcome: "missing" };
}

/** RFC 6749 2.3.1: the client ID and secret, each form-urlencoded, as HTTP Basic credentials. */
function basicCredentialsOf(authorization: string | null): { clientId: string; clientSecret: string } | null {
  const encoded = authorization?.match(/^Basic ([A-Za-z0-9+/=]+)$/i)?.[1];
  if (!encoded) return null;
  try {
    const [id, ...secret] = atob(encoded).split(":");
    return id && secret.length > 0 ? { clientId: formDecoded(id), clientSecret: formDecoded(secret.join(":")) } : null;
  } catch {
    return null;
  }
}

function formDecoded(value: string): string {
  return decodeURIComponent(value.replaceAll("+", " "));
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
 * replayed code finds nothing. (A3 issues only 5-minute tokens, so there's nothing for a replay to revoke yet; A4's
 * refresh tokens will be revoked when their code is replayed, PLAN 1.8.)
 */
async function redeemCode(code: string): Promise<RedeemedCode | null> {
  return env.CORE_DB.prepare(
    `UPDATE authorization_codes SET used = 1 WHERE code_hash = ? AND used = 0 AND expires_at > ?
     RETURNING app_id AS appId, account_id AS accountId, session_id AS sessionId, redirect_uri AS redirectUri,
               code_challenge AS codeChallenge, nonce`,
  )
    .bind(await sha256Hex(code), new Date().toISOString())
    .first<RedeemedCode>();
}

/** Whether the code went to this app, for this exact callback, with the challenge this verifier makes (S256). */
async function codeWasIssuedFor(redeemed: RedeemedCode, app: RegisteredApp, request: TokenRequest): Promise<boolean> {
  if (redeemed.appId !== app.id || redeemed.redirectUri !== request.redirectUri) return false;
  const challenge = base64Url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(request.codeVerifier)));
  return tokensMatch(redeemed.codeChallenge, challenge);
}
