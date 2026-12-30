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
     * Signs out of this app only, from a POST: revokes the session with the auth service, clears its cookie and
     * redirects to `redirectTo` (a path on this app, `/` by default).
     */
    signOut(request: Request, options?: {
        redirectTo?: string;
    }): Promise<Response>;
    /** The auth service's "Sign out of all Questionable Focus apps?" page, coming back to this app's home page. */
    signOutOfAllAppsUrl(request: Request): string;
}
/** Why a sign-in couldn't finish. */
export type SignInProblem = 
/** The sign-in took too long or was already used, or started in another browser: start again. */
"expired"
/** The callback doesn't belong to the sign-in this browser started. */
 | "mismatched"
/** The auth service sent back an OAuth error instead of a code. */
 | "refused";
export declare class SignInError extends Error {
    readonly problem: SignInProblem;
    constructor(problem: SignInProblem, message: string);
}
export declare function createAuthClient(options: AuthClientOptions): AuthClient;
