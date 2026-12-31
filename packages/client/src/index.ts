/**
 * Signs people in to a Questionable Focus app through the auth service (auth.questionablefocus.com), as its PLAN 1.6
 * describes, using only Web APIs, so it runs in a Worker, in Node and in tests alike. See docs/integrating-an-app.md.
 */
import * as oauth from "oauth4webapi";

import { authService, type Session, type SignInSecrets } from "./auth-service.ts";
import { sessionCookieName } from "./cookies.ts";
import { sealedCookies } from "./sealed-cookies.ts";
import { SignInError } from "./sign-in-error.ts";

export type { Session } from "./auth-service.ts";
export { addSessionCookies, carriesSessionCookie, sessionCookieName } from "./cookies.ts";
export { SignInError, type SignInProblem } from "./sign-in-error.ts";

export interface AuthClientOptions {
  /** The auth service's origin, such as `https://auth.questionablefocus.com`. */
  issuer: string;
  /** The app's ID in the auth service's registry (`app/apps.ts`). */
  clientId: string;
  /** The app's client secret: the `<APP>_CLIENT_SECRET` set on both Workers, at least 32 characters. */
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

export interface SessionCheck {
  session: Session | null;
  /** `Set-Cookie` headers the response must carry (see `addSessionCookies`): a refreshed session, or a cleared one. */
  headers: Headers;
}

export interface SignedIn {
  /** Who just signed in: the session the response starts. */
  session: Session;
  /**
   * The redirect back to the page the sign-in started from, setting the session cookie. The app returns it, and may
   * first add its own `Set-Cookie` headers or point `Location` at another path on the app (one it chose, never one
   * taken from the request).
   */
  response: Response;
}

export interface AuthClient {
  /**
   * Starts a sign-in: a redirect to the auth service's `/authorize`. Afterwards the person comes back to `returnTo`
   * (by default the request's `return_to` parameter), if it's a path on this app, or else to `/`.
   */
  signIn(request: Request, options?: { returnTo?: string }): Promise<Response>;
  /**
   * Finishes a sign-in at the callback route: who signed in, and the response that starts the app's session and
   * redirects to the page the sign-in started from. The person is signed in to the app only once the app returns that
   * response, so anything the app must do at sign-in goes between the two, and if that work throws, this sign-in signs no one in.
   * Throws a `SignInError` when the sign-in can't finish (the app shows a page saying so, with a link to try again),
   * and other errors when the auth service can't be reached.
   */
  handleCallback(request: Request): Promise<SignedIn>;
  /**
   * Who's signed in, checked with the auth service once the last check is older than `refreshAfterSeconds`. The
   * response must carry `headers`, or the refreshed session is lost and the person is signed out at the next check.
   */
  getSession(request: Request): Promise<SessionCheck>;
  /**
   * Signs out of this app only, from a same-origin POST: revokes the session with the auth service, clears its cookie
   * and redirects to `redirectTo` (a path on this app, `/` by default). Anything else is refused (403).
   */
  signOut(request: Request, options?: { redirectTo?: string }): Promise<Response>;
  /**
   * Signs out of this app and then of every Questionable Focus app, from a same-origin POST: signs out of this app as
   * `signOut` does, then redirects to the auth service's "Sign out of all Questionable Focus apps?" page, which comes
   * back to this app's home page. Anything else is refused (403).
   */
  signOutOfAllApps(request: Request): Promise<Response>;
}

const MAX_REFRESH_AFTER_SECONDS = 15 * 60;
const SIGN_IN_MAX_AGE_SECONDS = 10 * 60;
/** The auth service keeps an app session for 30 days from its last refresh (its PLAN, Q5). */
const SESSION_MAX_AGE_SECONDS = 30 * 24 * 60 * 60;
const MIN_SECRET_LENGTH = 32;

interface SignInInProgress extends SignInSecrets {
  returnTo: string;
}

interface StoredSession {
  session: Session;
  refreshToken: string;
  /** When the auth service last confirmed the person is still signed in, in milliseconds since the epoch. */
  checkedAt: number;
}

export function createAuthClient(options: AuthClientOptions): AuthClient {
  const settings = checkedSettings(options);
  const auth = authService(settings);
  const sealedCookie = sealedCookies(settings.sessionSecret);
  const sessionCookie = sealedCookie<StoredSession>(settings.sessionCookieName, SESSION_MAX_AGE_SECONDS);
  const signInCookie = sealedCookie<SignInInProgress>(`${settings.sessionCookieName}_sign_in`, SIGN_IN_MAX_AGE_SECONDS);
  const callbackUrl = (request: Request) => new URL(settings.callbackPath, request.url).href;

  /**
   * Signs out of the app, from a POST by its own pages only (anything else is refused): revokes the session with the
   * auth service, clears its cookie and redirects to `location(request)`.
   */
  async function signedOut(request: Request, location: (request: Request) => string): Promise<Response> {
    if (request.method !== "POST" || !isFromThisApp(request)) {
      return new Response("Sign out with this app's own Sign out button", { status: 403 });
    }
    const stored = await sessionCookie.read(request);
    if (typeof stored !== "string") {
      try {
        await auth.revoke(stored.refreshToken);
      } catch (error) {
        // The cookie is cleared all the same: the person asked to sign out, and the token goes with the cookie.
        console.error("Couldn't revoke the session with the auth service", error);
      }
    }
    return redirect(location(request), [sessionCookie.cleared]);
  }

  async function startedSession(session: Session, refreshToken: string): Promise<string> {
    return sessionCookie.set({ session, refreshToken, checkedAt: Date.now() });
  }

  /** Checks the session with the auth service by refreshing it, keeping the new refresh token whatever happens. */
  async function checkWithAuthService(stored: StoredSession): Promise<SessionCheck> {
    const refresh = await auth.refresh(stored.refreshToken);
    switch (refresh.outcome) {
      case "unavailable":
        // Neither trusted nor ended: the next request checks again.
        return sessionCheck(null);
      case "signed-out":
        return sessionCheck(null, sessionCookie.cleared);
      case "unchecked":
        // Kept, still due a check, so the replaced token isn't presented again and taken for reuse.
        return sessionCheck(null, await sessionCookie.set({ ...stored, refreshToken: refresh.refreshToken }));
      case "refreshed": {
        const { session, refreshToken } = refresh.tokens;
        if (session.accountId !== stored.session.accountId) return sessionCheck(null, sessionCookie.cleared);
        return sessionCheck(session, await startedSession(session, refreshToken));
      }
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
      };
      return redirect(await auth.authorizationUrl(callbackUrl(request), signIn), [await signInCookie.set(signIn)]);
    },

    async handleCallback(request) {
      const signIn = await signInCookie.read(request);
      if (typeof signIn === "string") {
        throw new SignInError("expired", "No sign-in in progress in this browser, or it took too long");
      }
      const { session, refreshToken } = await auth.exchangeCode(new URL(request.url), callbackUrl(request), signIn);
      const response = redirect(signIn.returnTo, [signInCookie.cleared, await startedSession(session, refreshToken)]);
      return { session, response };
    },

    async getSession(request) {
      const stored = await sessionCookie.read(request);
      if (stored === "absent") return sessionCheck(null);
      if (stored === "unreadable") return sessionCheck(null, sessionCookie.cleared);
      if (Date.now() - stored.checkedAt < settings.refreshAfterSeconds * 1000) return sessionCheck(stored.session);
      return checkWithAuthService(stored);
    },

    async signOut(request, { redirectTo } = {}) {
      return signedOut(request, ({ url }) => pathOnThisApp(redirectTo, new URL(url).origin) ?? "/");
    },

    async signOutOfAllApps(request) {
      return signedOut(request, ({ url }) => auth.signOutOfAllAppsUrl(new URL("/", url).href));
    },
  };
}

/**
 * `candidate` as a path on the app at `appOrigin`, or null if it's anything else: absolute URLs, `//` and `/\` (which
 * browsers read as another host), and anything that resolves to one, such as `/.//host`.
 */
function pathOnThisApp(candidate: string | null | undefined, appOrigin: string): string | null {
  if (!candidate || !isPath(candidate)) return null;
  const resolved = new URL(candidate, appOrigin);
  if (resolved.origin !== appOrigin || !isPath(resolved.pathname)) return null;
  return `${resolved.pathname}${resolved.search}${resolved.hash}`;
}

function isPath(value: string): boolean {
  return value.startsWith("/") && !value.startsWith("//") && !value.startsWith("/\\");
}

/** Whether the browser says the request came from the app's own pages (or it's not a browser that says). */
function isFromThisApp(request: Request): boolean {
  const site = request.headers.get("Sec-Fetch-Site");
  return site === null || site === "same-origin" || site === "none";
}

interface Settings {
  issuer: string;
  clientId: string;
  clientSecret: string;
  callbackPath: string;
  sessionSecret: string;
  sessionCookieName: string;
  refreshAfterSeconds: number;
  fetch: typeof fetch;
}

function checkedSettings(options: AuthClientOptions): Settings {
  const issuer = new URL(options.issuer);
  if (issuer.href !== `${issuer.origin}/` || !["https:", "http:"].includes(issuer.protocol)) {
    throw new Error("The issuer must be the auth service's origin, such as https://auth.questionablefocus.com");
  }
  if (issuer.protocol === "http:" && issuer.hostname !== "localhost") {
    throw new Error("The issuer must be https, except on localhost");
  }
  const callbackPath = options.callbackPath ?? "/auth/callback";
  if (!isPath(callbackPath)) throw new Error("callbackPath must be a path on the app, such as /auth/callback");
  const sessionSecret = options.sessionSecret ?? options.clientSecret;
  if ([options.clientSecret, sessionSecret].some((secret) => !secret || secret.length < MIN_SECRET_LENGTH)) {
    throw new Error(`The client secret (and any sessionSecret) must be at least ${MIN_SECRET_LENGTH} characters`);
  }
  const cookieName = options.sessionCookieName ?? sessionCookieName(options.clientId);
  if (!/^__Host-[\w-]+$/.test(cookieName)) throw new Error("The session cookie's name must start with __Host-");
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
    sessionCookieName: cookieName,
    refreshAfterSeconds,
    fetch: options.fetch ?? (async (input, init) => fetch(input, init)),
  };
}

function sessionCheck(session: Session | null, setCookie?: string): SessionCheck {
  const headers = new Headers();
  if (setCookie) headers.append("Set-Cookie", setCookie);
  return { session, headers };
}

function redirect(location: string, cookies: string[]): Response {
  const headers = new Headers({ Location: location, "Cache-Control": "no-store" });
  for (const setCookie of cookies) headers.append("Set-Cookie", setCookie);
  return new Response(null, { status: 302, headers });
}
