/**
 * Signs people in to a Questionable Focus app through the auth service (auth.questionablefocus.com), as its PLAN 1.6
 * describes, using only Web APIs, so it runs in a Worker, in Node and in tests alike. See docs/integrating-an-app.md.
 */
import * as oauth from "oauth4webapi";

import { cookie, cookieKey, readCookie, seal, unseal } from "./cookies.ts";

export interface AuthClientOptions {
  /** The auth service's origin, such as `https://auth.questionablefocus.com`. */
  issuer: string;
  /** The app's ID in the auth service's registry (`app/apps.ts`). */
  clientId: string;
  /** The app's client secret: the `<APP>_CLIENT_SECRET` set on both Workers. */
  clientSecret: string;
  /** The path of the app's callback route, registered for it in the auth service. Defaults to `/auth/callback`. */
  callbackPath?: string;
  /**
   * Encrypts the app's sign-in cookies (at least 32 characters). Defaults to a key derived from `clientSecret`, so
   * apps need no second secret; changing it signs everyone out of the app.
   */
  sessionSecret?: string;
  /** The session cookie's name, starting `__Host-`. Defaults to `__Host-<clientId>_session`. */
  sessionCookieName?: string;
  /**
   * How long, in seconds, a session is trusted before it's checked with the auth service again. At most 900 (15
   * minutes, the default), which is what the auth service asks of apps; shorter in tests.
   */
  refreshAfterSeconds?: number;
  /** How requests reach the auth service: the global `fetch` unless a test says otherwise. */
  fetch?: typeof fetch;
}

/** Who's signed in. Key the app's data on `accountId` only, never on `email`, which can change. */
export interface Session {
  /** The account ID (the ID token's `sub`): the same in every Questionable Focus app, and never reused. */
  accountId: string;
  email: string;
  emailVerified: boolean;
  name: string | null;
  picture: string | null;
}

export interface SessionCheck {
  session: Session | null;
  /** `Set-Cookie` headers the response must carry: a refreshed session, or a cleared one. */
  headers: Headers;
}

export interface AuthClient {
  /**
   * Starts a sign-in: a redirect to the auth service's `/authorize`. Afterwards the person comes back to `returnTo`
   * (by default the request's `return_to` parameter), if it's a path on this app, or else to `/`.
   */
  signIn(request: Request, options?: { returnTo?: string }): Promise<Response>;
  /**
   * Finishes a sign-in at the callback route: starts the app's session and redirects to the page the sign-in started
   * from. Throws a `SignInError` when the sign-in can't finish (the app shows a page saying so, with a link to try
   * again), and other errors when the auth service can't be reached.
   */
  handleCallback(request: Request): Promise<Response>;
  /**
   * Who's signed in, checked with the auth service once the last check is older than `refreshAfterSeconds`. The
   * response must carry `headers`, or the refreshed session is lost and the person is signed out at the next check.
   */
  getSession(request: Request): Promise<SessionCheck>;
  /**
   * Signs out of this app only, from a POST: revokes the session with the auth service, clears its cookie and
   * redirects to `redirectTo` (a path on this app, `/` by default).
   */
  signOut(request: Request, options?: { redirectTo?: string }): Promise<Response>;
  /** The auth service's "Sign out of all Questionable Focus apps?" page, coming back to this app's home page. */
  signOutOfAllAppsUrl(request: Request): string;
}

/** Why a sign-in couldn't finish. */
export type SignInProblem =
  /** The sign-in took too long or was already used, or started in another browser: start again. */
  | "expired"
  /** The callback doesn't belong to the sign-in this browser started. */
  | "mismatched"
  /** The auth service sent back an OAuth error instead of a code. */
  | "refused";

export class SignInError extends Error {
  constructor(
    readonly problem: SignInProblem,
    message: string,
  ) {
    super(message);
    this.name = "SignInError";
  }
}

const MAX_REFRESH_AFTER_SECONDS = 15 * 60;
const SIGN_IN_MAX_AGE_SECONDS = 10 * 60;
/** The auth service keeps an app session for 30 days from its last refresh (its PLAN, Q5). */
const SESSION_MAX_AGE_SECONDS = 30 * 24 * 60 * 60;
const MIN_SECRET_LENGTH = 32;

interface SignInInProgress {
  state: string;
  nonce: string;
  codeVerifier: string;
  returnTo: string;
  startedAt: number;
}

interface StoredSession extends Session {
  refreshToken: string;
  /** When the auth service last confirmed the person is still signed in, in milliseconds since the epoch. */
  checkedAt: number;
}

export function createAuthClient(options: AuthClientOptions): AuthClient {
  const settings = checkedSettings(options);
  const server = authServerMetadata(settings.issuer);
  const client: oauth.Client = { client_id: settings.clientId, id_token_signed_response_alg: "ES256" };
  const clientAuthentication = oauth.ClientSecretBasic(settings.clientSecret);
  const requestOptions = {
    [oauth.customFetch]: settings.fetch,
    [oauth.allowInsecureRequests]: new URL(settings.issuer).protocol === "http:",
  };
  /** The auth service's signing keys, fetched once per isolate and again when it signs with a new one. */
  const signingKeys: oauth.JWKSCacheInput = {};
  let keyForCookies: Promise<CryptoKey> | undefined;
  const sealingKey = () => (keyForCookies ??= cookieKey(settings.sessionSecret));

  const sessionCookie = {
    async read(request: Request): Promise<StoredSession | null> {
      const value = readCookie(request, settings.sessionCookieName);
      return value ? unseal<StoredSession>(await sealingKey(), settings.sessionCookieName, value) : null;
    },
    async set(session: StoredSession): Promise<string> {
      const sealed = await seal(await sealingKey(), settings.sessionCookieName, session);
      return cookie(settings.sessionCookieName, sealed, SESSION_MAX_AGE_SECONDS);
    },
    cleared: cookie(settings.sessionCookieName, "", 0),
  };

  const signInCookie = {
    async read(request: Request): Promise<SignInInProgress | null> {
      const value = readCookie(request, settings.signInCookieName);
      const signIn = value
        ? await unseal<SignInInProgress>(await sealingKey(), settings.signInCookieName, value)
        : null;
      return signIn && Date.now() - signIn.startedAt < SIGN_IN_MAX_AGE_SECONDS * 1000 ? signIn : null;
    },
    async set(signIn: SignInInProgress): Promise<string> {
      const sealed = await seal(await sealingKey(), settings.signInCookieName, signIn);
      return cookie(settings.signInCookieName, sealed, SIGN_IN_MAX_AGE_SECONDS);
    },
    cleared: cookie(settings.signInCookieName, "", 0),
  };

  const callbackUrl = (request: Request) => new URL(settings.callbackPath, request.url).href;

  /** The person an ID token names, after checking its signature against the auth service's published keys. */
  async function verifiedSession(response: Response, tokens: oauth.TokenEndpointResponse): Promise<StoredSession> {
    await oauth.validateApplicationLevelSignature(server, response, {
      ...requestOptions,
      [oauth.jwksCache]: signingKeys,
    });
    const claims = oauth.getValidatedIdTokenClaims(tokens);
    if (!claims || typeof claims.email !== "string" || !tokens.refresh_token) {
      throw new Error("The auth service's tokens have no ID token, email or refresh token");
    }
    return {
      accountId: claims.sub,
      email: claims.email,
      emailVerified: claims.email_verified === true,
      name: typeof claims.name === "string" ? claims.name : null,
      picture: typeof claims.picture === "string" ? claims.picture : null,
      refreshToken: tokens.refresh_token,
      checkedAt: Date.now(),
    };
  }

  /**
   * Checks the session with the auth service by refreshing it. `signed-out` when the auth service refuses it
   * (`invalid_grant`: the person signed out, lost access or was signed out of all apps); `unavailable` when it couldn't
   * be checked, so it's neither trusted nor ended.
   */
  async function refreshed(session: StoredSession): Promise<StoredSession | "signed-out" | "unavailable"> {
    try {
      const response = await oauth.refreshTokenGrantRequest(
        server,
        client,
        clientAuthentication,
        session.refreshToken,
        requestOptions,
      );
      const tokens = await oauth.processRefreshTokenResponse(server, client, response);
      const checked = await verifiedSession(response, tokens);
      return checked.accountId === session.accountId ? checked : "signed-out";
    } catch (error) {
      if (error instanceof oauth.ResponseBodyError && error.error === "invalid_grant") return "signed-out";
      console.error("Couldn't check the session with the auth service", error);
      return "unavailable";
    }
  }

  return {
    async signIn(request, { returnTo } = {}) {
      const url = new URL(request.url);
      const signIn: SignInInProgress = {
        state: oauth.generateRandomState(),
        nonce: oauth.generateRandomNonce(),
        codeVerifier: oauth.generateRandomCodeVerifier(),
        returnTo: pathOnThisApp(returnTo ?? url.searchParams.get("return_to"), url.origin) ?? "/",
        startedAt: Date.now(),
      };
      const authorize = new URL(server.authorization_endpoint ?? "");
      authorize.search = new URLSearchParams({
        client_id: settings.clientId,
        redirect_uri: callbackUrl(request),
        response_type: "code",
        scope: "openid email profile",
        state: signIn.state,
        nonce: signIn.nonce,
        code_challenge: await oauth.calculatePKCECodeChallenge(signIn.codeVerifier),
        code_challenge_method: "S256",
      }).toString();
      return redirect(authorize.href, [await signInCookie.set(signIn)]);
    },

    async handleCallback(request) {
      const signIn = await signInCookie.read(request);
      if (!signIn) throw new SignInError("expired", "No sign-in in progress in this browser, or it took too long");
      const callback = new URL(request.url);
      if (callback.searchParams.get("state") !== signIn.state) {
        throw new SignInError("mismatched", "The callback's state isn't this browser's sign-in");
      }
      let parameters: URLSearchParams;
      try {
        parameters = oauth.validateAuthResponse(server, client, callback, signIn.state);
      } catch (error) {
        if (error instanceof oauth.AuthorizationResponseError) {
          throw new SignInError("refused", `The auth service refused the sign-in: ${error.error}`);
        }
        throw error;
      }
      const response = await oauth.authorizationCodeGrantRequest(
        server,
        client,
        clientAuthentication,
        parameters,
        callbackUrl(request),
        signIn.codeVerifier,
        requestOptions,
      );
      let tokens: oauth.TokenEndpointResponse;
      try {
        tokens = await oauth.processAuthorizationCodeResponse(server, client, response, {
          expectedNonce: signIn.nonce,
          requireIdToken: true,
        });
      } catch (error) {
        if (error instanceof oauth.ResponseBodyError && error.error === "invalid_grant") {
          throw new SignInError("expired", "The auth service didn't accept the sign-in's code");
        }
        throw error;
      }
      const session = await verifiedSession(response, tokens);
      return redirect(signIn.returnTo, [signInCookie.cleared, await sessionCookie.set(session)]);
    },

    async getSession(request) {
      const headers = new Headers();
      const session = await sessionCookie.read(request);
      if (!session) {
        if (readCookie(request, settings.sessionCookieName) !== undefined)
          headers.append("Set-Cookie", sessionCookie.cleared);
        return { session: null, headers };
      }
      if (Date.now() - session.checkedAt < settings.refreshAfterSeconds * 1000) {
        return { session: withoutSecrets(session), headers };
      }
      const checked = await refreshed(session);
      if (checked === "unavailable") return { session: null, headers };
      headers.append("Set-Cookie", checked === "signed-out" ? sessionCookie.cleared : await sessionCookie.set(checked));
      return { session: checked === "signed-out" ? null : withoutSecrets(checked), headers };
    },

    async signOut(request, { redirectTo } = {}) {
      if (request.headers.get("Sec-Fetch-Site") === "cross-site") {
        return new Response("Sign out from this app's own pages", { status: 403 });
      }
      const session = await sessionCookie.read(request);
      if (session) {
        try {
          await oauth.processRevocationResponse(
            await oauth.revocationRequest(server, client, clientAuthentication, session.refreshToken, requestOptions),
          );
        } catch (error) {
          // The cookie is cleared all the same: the person asked to sign out, and the token goes with the cookie.
          console.error("Couldn't revoke the session with the auth service", error);
        }
      }
      const url = new URL(request.url);
      return redirect(pathOnThisApp(redirectTo, url.origin) ?? "/", [sessionCookie.cleared]);
    },

    signOutOfAllAppsUrl(request) {
      const signOut = new URL(server.end_session_endpoint ?? "");
      signOut.search = new URLSearchParams({
        client_id: settings.clientId,
        post_logout_redirect_uri: new URL("/", request.url).href,
      }).toString();
      return signOut.href;
    },
  };
}

/**
 * `candidate` as a path on the app at `appOrigin`, or null if it's anything else: absolute URLs, `//` and `/\` (which
 * browsers read as another host), and anything else that resolves elsewhere.
 */
function pathOnThisApp(candidate: string | null | undefined, appOrigin: string): string | null {
  if (!candidate?.startsWith("/") || candidate.startsWith("//") || candidate.startsWith("/\\")) return null;
  const resolved = new URL(candidate, appOrigin);
  return resolved.origin === appOrigin ? `${resolved.pathname}${resolved.search}${resolved.hash}` : null;
}

/** The auth service's endpoints, at the fixed paths its PLAN 1.6 gives them, so no discovery request is needed. */
function authServerMetadata(issuer: string): oauth.AuthorizationServer {
  return {
    issuer,
    authorization_endpoint: `${issuer}/authorize`,
    token_endpoint: `${issuer}/token`,
    jwks_uri: `${issuer}/.well-known/jwks.json`,
    revocation_endpoint: `${issuer}/revoke`,
    end_session_endpoint: `${issuer}/sign-out`,
    id_token_signing_alg_values_supported: ["ES256"],
  };
}

function checkedSettings(options: AuthClientOptions) {
  const issuer = new URL(options.issuer);
  if (issuer.href !== `${issuer.origin}/` || !["https:", "http:"].includes(issuer.protocol)) {
    throw new Error("The issuer must be the auth service's origin, such as https://auth.questionablefocus.com");
  }
  if (issuer.protocol === "http:" && issuer.hostname !== "localhost") {
    throw new Error("The issuer must be https, except on localhost");
  }
  const callbackPath = options.callbackPath ?? "/auth/callback";
  if (pathOnThisApp(callbackPath, "https://app.invalid") !== callbackPath)
    throw new Error("callbackPath must be a path");
  const sessionSecret = options.sessionSecret ?? options.clientSecret;
  if (!options.clientSecret || sessionSecret.length < MIN_SECRET_LENGTH) {
    throw new Error(`The client secret (or sessionSecret) must be at least ${MIN_SECRET_LENGTH} characters`);
  }
  const sessionCookieName = options.sessionCookieName ?? `__Host-${options.clientId}_session`;
  if (!/^__Host-[\w-]+$/.test(sessionCookieName)) throw new Error("The session cookie's name must start with __Host-");
  const refreshAfterSeconds = options.refreshAfterSeconds ?? MAX_REFRESH_AFTER_SECONDS;
  if (!(refreshAfterSeconds > 0 && refreshAfterSeconds <= MAX_REFRESH_AFTER_SECONDS)) {
    throw new Error(`refreshAfterSeconds must be more than 0 and at most ${MAX_REFRESH_AFTER_SECONDS}`);
  }
  return {
    issuer: issuer.origin,
    clientId: options.clientId,
    clientSecret: options.clientSecret,
    callbackPath,
    sessionSecret,
    sessionCookieName,
    signInCookieName: `${sessionCookieName}_sign_in`,
    refreshAfterSeconds,
    fetch: options.fetch ?? ((input, init) => fetch(input, init)),
  };
}

function withoutSecrets({ accountId, email, emailVerified, name, picture }: StoredSession): Session {
  return { accountId, email, emailVerified, name, picture };
}

function redirect(location: string, cookies: string[]): Response {
  const headers = new Headers({ Location: location, "Cache-Control": "no-store" });
  for (const setCookie of cookies) headers.append("Set-Cookie", setCookie);
  return new Response(null, { status: 302, headers });
}
