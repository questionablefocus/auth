/**
 * Signs people in to a Questionable Focus app through the auth service (auth.questionablefocus.com), as its PLAN 1.6
 * describes, using only Web APIs, so it runs in a Worker, in Node and in tests alike. See docs/integrating-an-app.md.
 */
import * as oauth from "oauth4webapi";
import { authService, SignInError } from "./auth-service.js";
import { cookieNameOf, sealedCookies } from "./cookies.js";
export { SignInError };
const MAX_REFRESH_AFTER_SECONDS = 15 * 60;
const SIGN_IN_MAX_AGE_SECONDS = 10 * 60;
/** The auth service keeps an app session for 30 days from its last refresh (its PLAN, Q5). */
const SESSION_MAX_AGE_SECONDS = 30 * 24 * 60 * 60;
const MIN_SECRET_LENGTH = 32;
export function createAuthClient(options) {
    const settings = checkedSettings(options);
    const auth = authService(settings);
    const sealedCookie = sealedCookies(settings.sessionSecret);
    const sessionCookie = sealedCookie(settings.sessionCookieName, SESSION_MAX_AGE_SECONDS);
    const signInCookie = sealedCookie(`${settings.sessionCookieName}_sign_in`, SIGN_IN_MAX_AGE_SECONDS);
    const callbackUrl = (request) => new URL(settings.callbackPath, request.url).href;
    async function startedSession(session, refreshToken) {
        return sessionCookie.set({ session, refreshToken, checkedAt: Date.now() });
    }
    /** Checks the session with the auth service by refreshing it, keeping the new refresh token whatever happens. */
    async function checkWithAuthService(stored) {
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
                if (session.accountId !== stored.session.accountId)
                    return sessionCheck(null, sessionCookie.cleared);
                return sessionCheck(session, await startedSession(session, refreshToken));
            }
        }
    }
    return {
        async signIn(request, { returnTo } = {}) {
            const url = new URL(request.url);
            const signIn = {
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
            return redirect(signIn.returnTo, [signInCookie.cleared, await startedSession(session, refreshToken)]);
        },
        async getSession(request) {
            const stored = await sessionCookie.read(request);
            if (stored === "absent")
                return sessionCheck(null);
            if (stored === "unreadable")
                return sessionCheck(null, sessionCookie.cleared);
            if (Date.now() - stored.checkedAt < settings.refreshAfterSeconds * 1000)
                return sessionCheck(stored.session);
            return checkWithAuthService(stored);
        },
        async signOut(request, { redirectTo } = {}) {
            if (request.method !== "POST" || !isFromThisApp(request)) {
                return new Response("Sign out with this app's own Sign out button", { status: 403 });
            }
            const stored = await sessionCookie.read(request);
            if (typeof stored !== "string") {
                try {
                    await auth.revoke(stored.refreshToken);
                }
                catch (error) {
                    // The cookie is cleared all the same: the person asked to sign out, and the token goes with the cookie.
                    console.error("Couldn't revoke the session with the auth service", error);
                }
            }
            return redirect(pathOnThisApp(redirectTo, new URL(request.url).origin) ?? "/", [sessionCookie.cleared]);
        },
        signOutOfAllAppsUrl(request) {
            return auth.signOutOfAllAppsUrl(new URL("/", request.url).href);
        },
    };
}
/**
 * Adds a session check's `Set-Cookie` headers to `response`, except for cookies the response sets itself: a sign-in
 * or sign-out route's own session cookie must win over the session the check refreshed on the way in. Use it in the
 * root middleware, so every response carries them.
 */
export function addSessionCookies(response, headers) {
    const setByTheResponse = new Set(response.headers.getSetCookie().map(cookieNameOf));
    for (const setCookie of headers.getSetCookie()) {
        if (!setByTheResponse.has(cookieNameOf(setCookie)))
            response.headers.append("Set-Cookie", setCookie);
    }
    return response;
}
/**
 * `candidate` as a path on the app at `appOrigin`, or null if it's anything else: absolute URLs, `//` and `/\` (which
 * browsers read as another host), and anything that resolves to one, such as `/.//host`.
 */
function pathOnThisApp(candidate, appOrigin) {
    if (!candidate || !isPath(candidate))
        return null;
    const resolved = new URL(candidate, appOrigin);
    if (resolved.origin !== appOrigin || !isPath(resolved.pathname))
        return null;
    return `${resolved.pathname}${resolved.search}${resolved.hash}`;
}
function isPath(value) {
    return value.startsWith("/") && !value.startsWith("//") && !value.startsWith("/\\");
}
/** Whether the browser says the request came from the app's own pages (or it's not a browser that says). */
function isFromThisApp(request) {
    const site = request.headers.get("Sec-Fetch-Site");
    return site === null || site === "same-origin" || site === "none";
}
function checkedSettings(options) {
    const issuer = new URL(options.issuer);
    if (issuer.href !== `${issuer.origin}/` || !["https:", "http:"].includes(issuer.protocol)) {
        throw new Error("The issuer must be the auth service's origin, such as https://auth.questionablefocus.com");
    }
    if (issuer.protocol === "http:" && issuer.hostname !== "localhost") {
        throw new Error("The issuer must be https, except on localhost");
    }
    const callbackPath = options.callbackPath ?? "/auth/callback";
    if (!isPath(callbackPath))
        throw new Error("callbackPath must be a path on the app, such as /auth/callback");
    const sessionSecret = options.sessionSecret ?? options.clientSecret;
    if ([options.clientSecret, sessionSecret].some((secret) => !secret || secret.length < MIN_SECRET_LENGTH)) {
        throw new Error(`The client secret (and any sessionSecret) must be at least ${MIN_SECRET_LENGTH} characters`);
    }
    const sessionCookieName = options.sessionCookieName ?? `__Host-${options.clientId}_session`;
    if (!/^__Host-[\w-]+$/.test(sessionCookieName))
        throw new Error("The session cookie's name must start with __Host-");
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
        refreshAfterSeconds,
        fetch: options.fetch ?? (async (input, init) => fetch(input, init)),
    };
}
function sessionCheck(session, setCookie) {
    const headers = new Headers();
    if (setCookie)
        headers.append("Set-Cookie", setCookie);
    return { session, headers };
}
function redirect(location, cookies) {
    const headers = new Headers({ Location: location, "Cache-Control": "no-store" });
    for (const setCookie of cookies)
        headers.append("Set-Cookie", setCookie);
    return new Response(null, { status: 302, headers });
}
