import { type Session, SignInError } from "./auth-service.ts";
export { SignInError };
export type { Session, SignInProblem } from "./auth-service.ts";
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
export interface AuthClient {
    /**
     * Starts a sign-in: a redirect to the auth service's `/authorize`. Afterwards the person comes back to `returnTo`
     * (by default the request's `return_to` parameter), if it's a path on this app, or else to `/`.
     */
    signIn(request: Request, options?: {
        returnTo?: string;
    }): Promise<Response>;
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
     * Signs out of this app only, from a same-origin POST: revokes the session with the auth service, clears its cookie
     * and redirects to `redirectTo` (a path on this app, `/` by default). Anything else is refused (403).
     */
    signOut(request: Request, options?: {
        redirectTo?: string;
    }): Promise<Response>;
    /** The auth service's "Sign out of all Questionable Focus apps?" page, coming back to this app's home page. */
    signOutOfAllAppsUrl(request: Request): string;
}
export declare function createAuthClient(options: AuthClientOptions): AuthClient;
/**
 * Adds a session check's `Set-Cookie` headers to `response`, except for cookies the response sets itself: a sign-in
 * or sign-out route's own session cookie must win over the session the check refreshed on the way in. Use it in the
 * root middleware, so every response carries them.
 */
export declare function addSessionCookies(response: Response, headers: Headers): Response;
