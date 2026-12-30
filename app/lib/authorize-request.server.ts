import { env } from "cloudflare:workers";

import { appEnvironmentFrom, findApp, isRegisteredCallback, type RegisteredApp } from "~/apps";

/** The parameters an app may send to /authorize, in the order they're written back out. */
const AUTHORIZE_PARAMETERS = [
  "client_id",
  "redirect_uri",
  "response_type",
  "scope",
  "state",
  "nonce",
  "code_challenge",
  "code_challenge_method",
] as const;
type AuthorizeParameter = (typeof AUTHORIZE_PARAMETERS)[number];

/** A base64url SHA-256 digest, as `S256` makes the PKCE challenge. */
const CODE_CHALLENGE_PATTERN = /^[A-Za-z0-9_-]{43}$/;
/** Generous for a random `state` or `nonce`, while keeping them out of headers' way. */
const MOST_OPAQUE_VALUE_LENGTH = 512;
/** The scopes an app may ask for. They don't change what the tokens carry. */
export const SUPPORTED_SCOPES: ReadonlySet<string> = new Set(["openid", "email", "profile"]);

/** An /authorize request that checked out: a registered app, one of its callbacks, and PKCE. */
export interface AuthorizeRequest {
  app: RegisteredApp;
  redirectUri: string;
  state: string;
  codeChallenge: string;
  nonce: string | null;
  /**
   * The request's own parameters, as a query string: how it's carried through signing in (in the sign-in page's URL,
   * then `pending_sign_ins.authorize_request`) and back to /authorize.
   */
  query: string;
}

/**
 * What to do with an /authorize request. Until both the app and its callback check out, nothing is sent anywhere: the
 * link is refused on our own page (`invalid-link`). After that, problems go back to the app's callback as an OAuth
 * `error`, with its `state`.
 */
export type AuthorizeRequestCheck =
  | { outcome: "valid"; request: AuthorizeRequest }
  | { outcome: "invalid-link" }
  | { outcome: "error"; redirectTo: string };

type OAuthError = "invalid_request" | "unsupported_response_type" | "invalid_scope";

export function checkAuthorizeRequest(search: URLSearchParams): AuthorizeRequestCheck {
  const environment = appEnvironmentFrom(env.APP_ENVIRONMENT);
  const parameters = singleValuedParameters(search);
  const app = parameters?.client_id ? findApp(parameters.client_id, environment) : undefined;
  const redirectUri = parameters?.redirect_uri;
  if (!parameters || !app || !redirectUri || !isRegisteredCallback(app, redirectUri, environment)) {
    return { outcome: "invalid-link" };
  }

  const { state, nonce, code_challenge: codeChallenge } = parameters;
  const validState = state && state.length <= MOST_OPAQUE_VALUE_LENGTH ? state : null;
  const refuse = (error: OAuthError, description: string): AuthorizeRequestCheck => ({
    outcome: "error",
    redirectTo: oauthErrorRedirect(redirectUri, error, description, validState),
  });

  if (!parameters.response_type) return refuse("invalid_request", "response_type is required");
  if (parameters.response_type !== "code") return refuse("unsupported_response_type", "Only `code` is supported");
  if (parameters.code_challenge_method !== "S256" || !codeChallenge || !CODE_CHALLENGE_PATTERN.test(codeChallenge)) {
    return refuse("invalid_request", "PKCE is required, with code_challenge_method=S256");
  }
  if (!validState) return refuse("invalid_request", `state is required, up to ${MOST_OPAQUE_VALUE_LENGTH} characters`);
  if (nonce !== undefined && (!nonce || nonce.length > MOST_OPAQUE_VALUE_LENGTH)) {
    return refuse("invalid_request", `nonce must be 1 to ${MOST_OPAQUE_VALUE_LENGTH} characters`);
  }
  if (parameters.scope !== undefined && !isSupportedScope(parameters.scope)) {
    return refuse("invalid_scope", "scope must include openid, and may add email and profile");
  }

  return {
    outcome: "valid",
    request: { app, redirectUri, state: validState, codeChallenge, nonce: nonce ?? null, query: queryOf(parameters) },
  };
}

/** /authorize for an app sign-in's query. It checks the whole request again every time. */
export function authorizeUrl(appSignInQuery: string): string {
  return `/authorize?${appSignInQuery}`;
}

/**
 * The sign-in page, carrying the app sign-in (if any) so it resumes afterwards: for a signed-out person, "Not you?",
 * and "Try again" after a sign-in that didn't finish.
 */
export function signInUrl(appSignInQuery: string | null): string {
  return appSignInQuery ? `/sign-in?${appSignInQuery}` : "/sign-in";
}

/** Where a finished sign-in goes: back to the app sign-in it paused, or the account. */
export function urlAfterSignIn(appSignInQuery: string | null): string {
  return appSignInQuery ? authorizeUrl(appSignInQuery) : "/";
}

/** The app's callback with an authorization code (or an `error`), and its `state`. */
export function callbackRedirect(redirectUri: string, parameters: Record<string, string>): string {
  const url = new URL(redirectUri);
  for (const [name, value] of Object.entries(parameters)) url.searchParams.set(name, value);
  return url.href;
}

function oauthErrorRedirect(redirectUri: string, error: OAuthError, description: string, state: string | null) {
  return callbackRedirect(redirectUri, { error, error_description: description, ...(state ? { state } : {}) });
}

/** The /authorize parameters present, or null if any is repeated (OAuth forbids it). Others are ignored. */
function singleValuedParameters(search: URLSearchParams): Partial<Record<AuthorizeParameter, string>> | null {
  const parameters: Partial<Record<AuthorizeParameter, string>> = {};
  for (const name of AUTHORIZE_PARAMETERS) {
    const values = search.getAll(name);
    if (values.length > 1) return null;
    if (values[0] !== undefined) parameters[name] = values[0];
  }
  return parameters;
}

export function isSupportedScope(scope: string): boolean {
  const scopes = scope.split(" ");
  return scopes.includes("openid") && scopes.every((each) => SUPPORTED_SCOPES.has(each));
}

function queryOf(parameters: Partial<Record<AuthorizeParameter, string>>): string {
  const query = new URLSearchParams();
  for (const name of AUTHORIZE_PARAMETERS) {
    const value = parameters[name];
    if (value !== undefined) query.set(name, value);
  }
  return query.toString();
}
