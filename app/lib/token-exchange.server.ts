import { env } from "cloudflare:workers";

import { appEnvironmentFrom, findApp, type RegisteredApp } from "~/apps";

import { canSignIdTokens, ID_TOKEN_LIFETIME_SECONDS, signIdToken } from "./id-tokens.server";
import { base64Url, sha256Hex, tokensMatch } from "./tokens.server";

/** RFC 7636: 43 to 128 unreserved characters. */
const CODE_VERIFIER_PATTERN = /^[A-Za-z0-9._~-]{43,128}$/;

type TokenError = "invalid_request" | "invalid_client" | "invalid_grant" | "unsupported_grant_type" | "server_error";

/** An OAuth error response (RFC 6749 5.2). A client that failed to authenticate is told how to (401). */
export function tokenError(error: TokenError, description: string, status = 400): Response {
  const headers: HeadersInit = error === "invalid_client" ? { "WWW-Authenticate": 'Basic realm="auth"' } : {};
  return Response.json({ error, error_description: description }, { status, headers });
}

/**
 * Redeems an authorization code for an ID token (PLAN 1.2 step 6): authenticates the app, takes the code once, checks
 * it was issued to this app for this callback with this PKCE verifier, and signs an ID token for its account.
 */
export async function exchangeAuthorizationCode(request: Request): Promise<Response> {
  const form = await formOf(request);
  if (!form) return tokenError("invalid_request", "Send the request as application/x-www-form-urlencoded");
  const client = await authenticateClient(request, form);
  if ("refusal" in client) return client.refusal;

  if (form.get("grant_type") !== "authorization_code") {
    return tokenError("unsupported_grant_type", "Only authorization_code is supported");
  }
  const code = form.get("code");
  const redirectUri = form.get("redirect_uri");
  const codeVerifier = form.get("code_verifier");
  if (typeof code !== "string" || typeof redirectUri !== "string" || typeof codeVerifier !== "string") {
    return tokenError("invalid_request", "code, redirect_uri and code_verifier are required");
  }
  if (!CODE_VERIFIER_PATTERN.test(codeVerifier)) return tokenError("invalid_request", "code_verifier isn't valid");
  // Before taking the code, so a missing key doesn't use it up.
  if (!(await canSignIdTokens())) return tokenError("server_error", "Sign-in isn't available yet", 503);

  const redeemed = await redeemCode(code);
  if (
    !redeemed ||
    redeemed.appId !== client.app.id ||
    redeemed.redirectUri !== redirectUri ||
    !(await tokensMatch(redeemed.codeChallenge, await pkceChallengeOf(codeVerifier)))
  ) {
    return tokenError("invalid_grant", "The code is invalid, expired, used, or wasn't issued for this request");
  }
  const account = await accountSignedInWith(redeemed);
  if (!account) return tokenError("invalid_grant", "The person has signed out since this code was issued");

  const idToken = await signIdToken({
    iss: new URL(request.url).origin,
    sub: redeemed.accountId,
    aud: client.app.id,
    nonce: redeemed.nonce,
    email: account.email,
    email_verified: account.emailVerified === 1,
    name: account.name,
    picture: account.pictureUrl,
  });
  if (!idToken) return tokenError("server_error", "Sign-in isn't available yet", 503);
  return Response.json(
    { id_token: idToken, token_type: "Bearer", expires_in: ID_TOKEN_LIFETIME_SECONDS },
    { headers: { "Cache-Control": "no-store", Pragma: "no-cache" } },
  );
}

async function formOf(request: Request): Promise<FormData | null> {
  if (!request.headers.get("Content-Type")?.startsWith("application/x-www-form-urlencoded")) return null;
  try {
    return await request.formData();
  } catch {
    return null;
  }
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
  if (credentials === "both") {
    return { refusal: tokenError("invalid_request", "Use one way of authenticating the client, not two") };
  }
  const app = credentials && findApp(credentials.clientId, appEnvironmentFrom(env.APP_ENVIRONMENT));
  if (!credentials || !app) return { refusal: tokenError("invalid_client", "Unknown client", 401) };
  const expectedSecret: unknown = Reflect.get(env, app.clientSecretName);
  if (typeof expectedSecret !== "string" || !expectedSecret) {
    console.error(`${app.clientSecretName} isn't set, so ${app.id} can't sign in`);
    return { refusal: tokenError("server_error", `${app.name} can't sign in yet`, 503) };
  }
  if (!(await tokensMatch(expectedSecret, credentials.clientSecret))) {
    return { refusal: tokenError("invalid_client", "Client authentication failed", 401) };
  }
  return { app };
}

function clientCredentialsOf(
  request: Request,
  form: FormData,
): { clientId: string; clientSecret: string } | "both" | null {
  const basic = basicCredentialsOf(request.headers.get("Authorization"));
  const clientId = form.get("client_id");
  const clientSecret = form.get("client_secret");
  if (basic && clientSecret !== null) return "both";
  if (basic) return typeof clientId === "string" && clientId !== basic.clientId ? null : basic;
  return typeof clientId === "string" && typeof clientSecret === "string" ? { clientId, clientSecret } : null;
}

/** RFC 6749 2.3.1: the client ID and secret, each form-urlencoded, as HTTP Basic credentials. */
function basicCredentialsOf(authorization: string | null): { clientId: string; clientSecret: string } | null {
  const encoded = authorization?.match(/^Basic ([A-Za-z0-9+/=]+)$/)?.[1];
  if (!encoded) return null;
  try {
    const [id, ...secret] = atob(encoded).split(":");
    return id && secret.length > 0 ? { clientId: formDecoded(id), clientSecret: formDecoded(secret.join(":")) } : null;
  } catch {
    return null;
  }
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
 * replayed code finds nothing. (A3 issues only short-lived ID tokens, so there's nothing for a replay to revoke yet; A4's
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

/** The account the code was issued to, if the auth session it was issued in is still live. */
async function accountSignedInWith(redeemed: RedeemedCode) {
  return env.CORE_DB.prepare(
    `SELECT accounts.email, accounts.email_verified AS emailVerified, accounts.name, accounts.picture_url AS pictureUrl
     FROM sessions JOIN accounts ON accounts.id = sessions.account_id
     WHERE sessions.id = ? AND accounts.id = ? AND sessions.revoked_at IS NULL AND sessions.expires_at > ?`,
  )
    .bind(redeemed.sessionId, redeemed.accountId, new Date().toISOString())
    .first<{ email: string; emailVerified: number; name: string | null; pictureUrl: string | null }>();
}

/** A form-urlencoded value, as each half of HTTP Basic client credentials is. */
function formDecoded(value: string): string {
  return decodeURIComponent(value.replaceAll("+", " "));
}

/** S256: the base64url SHA-256 of the verifier. */
async function pkceChallengeOf(codeVerifier: string): Promise<string> {
  return base64Url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(codeVerifier)));
}
