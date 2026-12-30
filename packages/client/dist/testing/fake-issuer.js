/**
 * A fake auth service for apps' tests, so they needn't run the real one and the WorkOS emulator. It serves the
 * endpoints the shared client uses, at the same paths (plus discovery and the JWKS), signs ID tokens with a key it
 * makes for itself, and signs a test person in without asking. A `fetch` handler of Web APIs only, so it runs in Node
 * (see `./node.ts`, for Playwright and Vitest's global setup) or in a Worker's tests. It only runs on test hosts: anyone
 * can sign in to it as anyone.
 */
import * as oauth from "oauth4webapi";
import { endpointsOf } from "../endpoints.js";
import { newSigningKey, signJwt } from "./signing.js";
const DEFAULT_PERSON = { email: "test-person@example.com", name: "Test Person" };
const AUTH_SESSION_COOKIE = "fake_issuer_session";
const TOKEN_LIFETIME_SECONDS = 300;
const CODE_LIFETIME_MS = 60_000;
const REFRESH_GRACE_MS = 30_000;
const TEST_HOSTS = /^(localhost|127\.0\.0\.1|\[::1\]|.+\.(test|localhost|example))$/;
export function createFakeIssuer(options) {
    const issuerUrl = new URL(options.issuer);
    if (!TEST_HOSTS.test(issuerUrl.hostname)) {
        throw new Error("The fake issuer only runs on localhost or a test domain: anyone can sign in to it as anyone");
    }
    const endpoints = endpointsOf(issuerUrl.origin);
    const apps = new Map(options.apps.map((app) => [app.clientId, app]));
    const codes = new Map();
    const appSessions = new Map();
    let signingKey;
    const key = () => (signingKey ??= newSigningKey());
    async function authorize(request) {
        const query = new URL(request.url).searchParams;
        const app = apps.get(query.get("client_id") ?? "");
        const redirectUri = query.get("redirect_uri") ?? "";
        if (!app?.redirectUris.includes(redirectUri)) {
            return new Response("This sign-in link isn't right: unknown app or callback", { status: 400 });
        }
        const back = new URL(redirectUri);
        back.searchParams.set("state", query.get("state") ?? "");
        const codeChallenge = query.get("code_challenge");
        if (query.get("response_type") !== "code" || query.get("code_challenge_method") !== "S256" || !codeChallenge) {
            back.searchParams.set("error", "invalid_request");
            return redirect(back.href);
        }
        const authSession = readCookie(request, AUTH_SESSION_COOKIE) ?? oauth.generateRandomState();
        const code = oauth.generateRandomCodeVerifier();
        codes.set(code, {
            clientId: app.clientId,
            redirectUri,
            codeChallenge,
            nonce: query.get("nonce"),
            person: await signedInPerson(query.get("login_hint") || null),
            authSession,
            expiresAt: Date.now() + CODE_LIFETIME_MS,
        });
        back.searchParams.set("code", code);
        return redirect(back.href, `${AUTH_SESSION_COOKIE}=${authSession}; Path=/; HttpOnly; SameSite=Lax`);
    }
    async function signedInPerson(loginHint) {
        const person = loginHint ? { email: loginHint } : (options.person ?? DEFAULT_PERSON);
        return {
            accountId: person.accountId ?? (await ulidShapedIdFor(person.email)),
            email: person.email,
            name: person.name ?? null,
            picture: person.picture ?? null,
            emailVerified: person.emailVerified ?? true,
        };
    }
    const redeemCode = async (app, form) => {
        const code = form.get("code") ?? "";
        const issued = codes.get(code);
        codes.delete(code);
        if (!issued ||
            issued.expiresAt < Date.now() ||
            issued.clientId !== app.clientId ||
            issued.redirectUri !== form.get("redirect_uri") ||
            issued.codeChallenge !== (await oauth.calculatePKCECodeChallenge(form.get("code_verifier") ?? ""))) {
            return oauthError("invalid_grant");
        }
        const sessionId = oauth.generateRandomState();
        const session = {
            clientId: app.clientId,
            person: issued.person,
            authSession: issued.authSession,
            currentToken: newRefreshToken(sessionId),
        };
        appSessions.set(sessionId, session);
        return tokens(session, issued.nonce);
    };
    /**
     * Rotates the app session's refresh token. The token just replaced gets the same new one for 30 seconds; any other
     * old token is reuse, which ends the session, as in the auth service.
     */
    const refresh = async (app, form) => {
        const presented = form.get("refresh_token") ?? "";
        const sessionId = sessionIdOf(presented);
        const session = appSessions.get(sessionId);
        if (!session || session.clientId !== app.clientId)
            return oauthError("invalid_grant");
        if (presented === session.currentToken) {
            session.previous = { token: presented, until: Date.now() + REFRESH_GRACE_MS };
            session.currentToken = newRefreshToken(sessionId);
            return tokens(session, null);
        }
        if (presented === session.previous?.token && Date.now() < session.previous.until)
            return tokens(session, null);
        appSessions.delete(sessionId);
        return oauthError("invalid_grant");
    };
    const grants = { authorization_code: redeemCode, refresh_token: refresh };
    async function token(request) {
        const form = new URLSearchParams(await request.text());
        const app = authenticatedApp(request, form);
        if (!app)
            return oauthError("invalid_client", 401);
        const grant = grants[form.get("grant_type") ?? ""];
        return grant ? grant(app, form) : oauthError("unsupported_grant_type");
    }
    /** Ends the app session any of its tokens names, if it's this app's. Answers 200 whatever the token. */
    async function revoke(request) {
        const form = new URLSearchParams(await request.text());
        const app = authenticatedApp(request, form);
        if (!app)
            return oauthError("invalid_client", 401);
        const sessionId = sessionIdOf(form.get("token") ?? "");
        if (appSessions.get(sessionId)?.clientId === app.clientId)
            appSessions.delete(sessionId);
        return new Response(null, { status: 200 });
    }
    /**
     * Signs this browser out of every app straight away (the real one asks first) and goes back to the app's home page.
     * Other browsers, and so other tests sharing the fake, stay signed in.
     */
    function signOut(request) {
        const query = new URL(request.url).searchParams;
        const app = apps.get(query.get("client_id") ?? "");
        const back = query.get("post_logout_redirect_uri") ?? "";
        const homePages = app?.redirectUris.map((redirectUri) => new URL("/", redirectUri).href) ?? [];
        if (!homePages.includes(back))
            return new Response("This sign-out link isn't right", { status: 400 });
        const authSession = readCookie(request, AUTH_SESSION_COOKIE);
        for (const [sessionId, session] of appSessions) {
            if (session.authSession === authSession)
                appSessions.delete(sessionId);
        }
        const destination = new URL(back);
        if (query.has("state"))
            destination.searchParams.set("state", query.get("state") ?? "");
        return redirect(destination.href);
    }
    /** The app named and authenticated by HTTP Basic (RFC 6749 2.3.1) or by `client_id` and `client_secret` in the form. */
    function authenticatedApp(request, form) {
        const [clientId, clientSecret] = basicCredentialsOf(request) ?? [form.get("client_id"), form.get("client_secret")];
        const app = apps.get(clientId ?? "");
        return app && app.clientSecret === clientSecret ? app : null;
    }
    async function tokens(session, nonce) {
        const { person } = session;
        const now = Math.floor(Date.now() / 1000);
        const idToken = await signJwt(await key(), {
            iss: issuerUrl.origin,
            sub: person.accountId,
            aud: session.clientId,
            iat: now,
            exp: now + TOKEN_LIFETIME_SECONDS,
            email: person.email,
            email_verified: person.emailVerified,
            ...(person.name === null ? {} : { name: person.name }),
            ...(person.picture === null ? {} : { picture: person.picture }),
            ...(nonce === null ? {} : { nonce }),
        });
        return Response.json({
            access_token: oauth.generateRandomCodeVerifier(),
            token_type: "Bearer",
            expires_in: TOKEN_LIFETIME_SECONDS,
            id_token: idToken,
            refresh_token: session.currentToken,
        }, { headers: { "Cache-Control": "no-store" } });
    }
    const routes = {
        "GET /.well-known/openid-configuration": () => Response.json(discovery(endpoints)),
        [`GET ${pathOf(endpoints.jwks_uri)}`]: async () => Response.json({ keys: [(await key()).publicJwk] }),
        [`GET ${pathOf(endpoints.authorization_endpoint)}`]: authorize,
        [`POST ${pathOf(endpoints.token_endpoint)}`]: token,
        [`POST ${pathOf(endpoints.revocation_endpoint)}`]: revoke,
        [`GET ${pathOf(endpoints.end_session_endpoint)}`]: signOut,
    };
    return {
        issuer: issuerUrl.origin,
        signOutEverywhere: () => appSessions.clear(),
        async fetch(request) {
            const route = routes[`${request.method} ${new URL(request.url).pathname}`];
            return route ? route(request) : new Response("Not found", { status: 404 });
        },
    };
}
function pathOf(endpoint) {
    return new URL(endpoint).pathname;
}
/** What the fake serves, described as the auth service describes itself (without `/userinfo`, which it lacks). */
function discovery(endpoints) {
    return {
        ...endpoints,
        response_types_supported: ["code"],
        grant_types_supported: ["authorization_code", "refresh_token"],
        code_challenge_methods_supported: ["S256"],
        token_endpoint_auth_methods_supported: ["client_secret_basic", "client_secret_post"],
        subject_types_supported: ["public"],
        scopes_supported: ["openid", "email", "profile"],
    };
}
/** A refresh token naming its app session, `<session ID>.<secret>`, as the auth service's do. */
function newRefreshToken(sessionId) {
    return `${sessionId}.${oauth.generateRandomCodeVerifier()}`;
}
function sessionIdOf(refreshToken) {
    return refreshToken.split(".")[0] ?? "";
}
/** 26 Crockford base32 characters from the email's hash, shaped like the auth service's ULID account IDs. */
async function ulidShapedIdFor(email) {
    const alphabet = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
    const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(email)));
    // A ULID's first character carries only 3 bits, so it's 0–7.
    return Array.from(hash.slice(0, 26), (byte, index) => alphabet[index === 0 ? byte % 8 : byte % 32]).join("");
}
/**
 * HTTP Basic credentials, each form-urlencoded (RFC 6749 2.3.1); null if there's no Basic header, and credentials
 * that match no app if it's malformed.
 */
function basicCredentialsOf(request) {
    const encoded = request.headers.get("Authorization")?.match(/^Basic ([A-Za-z0-9+/=]+)$/i)?.[1];
    if (!encoded)
        return null;
    try {
        const [id = "", ...secret] = atob(encoded).split(":");
        return [formDecoded(id), formDecoded(secret.join(":"))];
    }
    catch {
        return ["", ""];
    }
}
function formDecoded(value) {
    return decodeURIComponent(value.replaceAll("+", " "));
}
function readCookie(request, name) {
    for (const pair of (request.headers.get("Cookie") ?? "").split(";")) {
        const [key, ...value] = pair.trim().split("=");
        if (key === name)
            return value.join("=");
    }
    return undefined;
}
function oauthError(error, status = 400) {
    return Response.json({ error }, { status, headers: { "Cache-Control": "no-store" } });
}
function redirect(location, setCookie) {
    const headers = new Headers({ Location: location });
    if (setCookie)
        headers.set("Set-Cookie", setCookie);
    return new Response(null, { status: 302, headers });
}
