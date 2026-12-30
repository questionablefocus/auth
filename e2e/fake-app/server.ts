/**
 * A minimal app that signs people in through the auth service, as PLAN 1.6 describes, for the end-to-end tests. It's a
 * plain Node server that Playwright starts (playwright.config.ts), never part of the Worker, so production can't reach
 * it; the auth service only knows it as `fake-app` in development.
 *
 * - Any page shows who's signed in, or a "Sign in" link that remembers the page.
 * - `/auth/sign-in` sends the person to /authorize with PKCE, `state` and `nonce`, keeping them and the page to return
 *   to in its own short-lived `__Host-` cookie. (Unsigned here: it only holds the browser's own secrets, and `state` is
 *   checked against the callback. A real app's shared client may also sign or encrypt it.)
 * - `/auth/callback` checks `state`, redeems the code at /token, verifies the ID token against the published keys
 *   (signature, issuer, audience, expiry, nonce), starts its own session holding the refresh token, and returns to the
 *   page.
 * - Every page checks the session with the auth service once it's older than the refresh interval (at most 15 minutes;
 *   `FAKE_APP_REFRESH_SECONDS`, short in the tests): it refreshes at /token, keeping the new refresh token. Refused
 *   (`invalid_grant`), the person has signed out, lost access or been signed out of all apps, so the session ends.
 * - `/auth/sign-out` revokes the refresh token at /revoke, ends the session and shows `/signed-out`, which links to the
 *   auth service's "Sign out of all Questionable Focus apps?" page, coming back to this app's home page.
 */
import { createHash, randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";

import { createRemoteJWKSet, jwtVerify } from "jose";

const PORT = Number(requireSetting("FAKE_APP_PORT"));
const AUTH_ORIGIN = requireSetting("AUTH_ORIGIN");
const CLIENT_SECRET = requireSetting("FAKE_APP_CLIENT_SECRET");
/** Apps must check back with the auth service at least every 15 minutes (PLAN 1.6). */
const REFRESH_INTERVAL_MS = refreshIntervalSeconds() * 1000;
const CLIENT_ID = "fake-app";
const HOME = `http://localhost:${PORT}/`;
const CALLBACK = `http://localhost:${PORT}/auth/callback`;
const SIGN_IN_COOKIE = "__Host-fake_app_sign_in";
const SESSION_COOKIE = "__Host-fake_app_session";

const publishedKeys = createRemoteJWKSet(new URL("/.well-known/jwks.json", AUTH_ORIGIN));
interface Person {
  sub: string;
  email: string;
  name: string;
}

interface Session extends Person {
  refreshToken: string;
  /** When the auth service last confirmed the person is still signed in. */
  checkedAt: number;
}

/** Who each session belongs to, and its refresh token, in memory: plenty for a test app. */
const sessions = new Map<string, Session>();

interface SignInInProgress {
  state: string;
  nonce: string;
  codeVerifier: string;
  returnTo: string;
}

createServer((request, response) => {
  handle(request, response).catch((error: unknown) => {
    console.error("The fake app failed", error);
    send(response, 500, page("Something went wrong", "<p>The fake app couldn't finish that.</p>"));
  });
}).listen(PORT, () => console.log(`Fake app on http://localhost:${PORT}, signing in with ${AUTH_ORIGIN}`));

async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
  const url = new URL(request.url ?? "/", `http://localhost:${PORT}`);
  if (url.pathname === "/health") return send(response, 200, "ok");
  if (url.pathname === "/auth/sign-in") return startSignIn(url, response);
  if (url.pathname === "/auth/callback") return finishSignIn(request, url, response);
  if (url.pathname === "/auth/sign-out" && request.method === "POST") return signOut(request, response);
  if (url.pathname === "/signed-out") return showSignedOutPage(response);
  return showPage(request, url, response);
}

async function showPage(request: IncomingMessage, url: URL, response: ServerResponse): Promise<void> {
  const sessionId = readCookie(request, SESSION_COOKIE) ?? "";
  const person = await checkedSession(sessionId);
  const body = person
    ? `<p>Signed in as ${escapeHtml(person.name)} (${escapeHtml(person.email)})</p>
       <form method="post" action="/auth/sign-out"><button>Sign out</button></form>`
    : `<p>Not signed in</p>
       <a href="/auth/sign-in?return_to=${encodeURIComponent(url.pathname)}">Sign in</a>`;
  const endedSession = sessionId && !person ? [clearedCookie(SESSION_COOKIE)] : [];
  send(response, 200, page(`Fake App: ${url.pathname}`, body), endedSession);
}

/**
 * The session, checked with the auth service if it hasn't been within the refresh interval. A refresh it refuses ends
 * the session; any other failure is thrown, so the page fails rather than trusting a session it couldn't check.
 */
async function checkedSession(sessionId: string): Promise<Session | null> {
  const session = sessions.get(sessionId);
  if (!session || Date.now() - session.checkedAt < REFRESH_INTERVAL_MS) return session ?? null;
  const refreshed = await refreshWithAuthService(session.refreshToken);
  if (refreshed === "signed-out") {
    sessions.delete(sessionId);
    return null;
  }
  if (refreshed.person.sub !== session.sub) throw new Error("The refreshed ID token is for someone else");
  const checked = { ...refreshed.person, refreshToken: refreshed.refreshToken, checkedAt: Date.now() };
  sessions.set(sessionId, checked);
  return checked;
}

/**
 * Refreshes at /token, keeping the new refresh token. `invalid_grant` means the person is signed out of this app; any
 * other failure is thrown.
 */
async function refreshWithAuthService(
  refreshToken: string,
): Promise<{ person: Person; refreshToken: string } | "signed-out"> {
  const response = await postToAuth("/token", { grant_type: "refresh_token", refresh_token: refreshToken });
  if (response.status === 400 && ((await response.json()) as { error?: string }).error === "invalid_grant") {
    return "signed-out";
  }
  if (!response.ok) throw new Error(`/token answered ${response.status} to a refresh`);
  const tokens = (await response.json()) as { id_token: string; refresh_token: string };
  return { person: (await verifiedIdToken(tokens.id_token)).person, refreshToken: tokens.refresh_token };
}

/** Signs out of this app only: revokes the refresh token with the auth service, then forgets the session. */
async function signOut(request: IncomingMessage, response: ServerResponse): Promise<void> {
  const sessionId = readCookie(request, SESSION_COOKIE) ?? "";
  const session = sessions.get(sessionId);
  if (session) {
    const revoked = await postToAuth("/revoke", { token: session.refreshToken, token_type_hint: "refresh_token" });
    if (!revoked.ok) throw new Error(`/revoke answered ${revoked.status}`);
    sessions.delete(sessionId);
  }
  redirect(response, "/signed-out", [clearedCookie(SESSION_COOKIE)]);
}

function showSignedOutPage(response: ServerResponse): void {
  const signOutOfAllApps = new URL("/sign-out", AUTH_ORIGIN);
  signOutOfAllApps.search = new URLSearchParams({ client_id: CLIENT_ID, post_logout_redirect_uri: HOME }).toString();
  send(
    response,
    200,
    page(
      "You've signed out of Fake App",
      `<a href="/auth/sign-in?return_to=%2F">Sign in again</a>
       <p><a href="${escapeHtml(signOutOfAllApps.href)}">Sign out of all Questionable Focus apps</a></p>`,
    ),
  );
}

function startSignIn(url: URL, response: ServerResponse): void {
  const signIn: SignInInProgress = {
    state: randomToken(),
    nonce: randomToken(),
    codeVerifier: randomToken(),
    returnTo: safeReturnPath(url.searchParams.get("return_to")),
  };
  const authorize = new URL("/authorize", AUTH_ORIGIN);
  authorize.search = new URLSearchParams({
    client_id: CLIENT_ID,
    redirect_uri: CALLBACK,
    response_type: "code",
    scope: "openid email profile",
    state: signIn.state,
    nonce: signIn.nonce,
    code_challenge: createHash("sha256").update(signIn.codeVerifier).digest("base64url"),
    code_challenge_method: "S256",
  }).toString();
  const cookieValue = Buffer.from(JSON.stringify(signIn)).toString("base64url");
  redirect(response, authorize.href, [cookie(SIGN_IN_COOKIE, cookieValue, 600)]);
}

async function finishSignIn(request: IncomingMessage, url: URL, response: ServerResponse): Promise<void> {
  const signIn = signInInProgress(request);
  const code = url.searchParams.get("code");
  if (!signIn || !code || url.searchParams.get("state") !== signIn.state) {
    return send(
      response,
      400,
      page("Sign-in failed", `<p>${escapeHtml(url.searchParams.get("error") ?? "Bad state")}</p>`),
    );
  }
  const tokens = await postToAuth("/token", {
    grant_type: "authorization_code",
    code,
    redirect_uri: CALLBACK,
    code_verifier: signIn.codeVerifier,
  });
  if (!tokens.ok) return send(response, 502, page("Sign-in failed", `<p>/token said ${tokens.status}</p>`));
  const { id_token: idToken, refresh_token: refreshToken } = (await tokens.json()) as {
    id_token: string;
    refresh_token: string;
  };
  const { nonce, person } = await verifiedIdToken(idToken);
  if (nonce !== signIn.nonce) {
    return send(response, 400, page("Sign-in failed", "<p>The ID token isn't for this sign-in</p>"));
  }
  const sessionId = randomToken();
  sessions.set(sessionId, { ...person, refreshToken, checkedAt: Date.now() });
  redirect(response, signIn.returnTo, [clearedCookie(SIGN_IN_COOKIE), cookie(SESSION_COOKIE, sessionId)]);
}

/** POSTs a form to the auth service, authenticating as this app with HTTP Basic. */
async function postToAuth(path: "/token" | "/revoke", fields: Record<string, string>): Promise<Response> {
  return fetch(new URL(path, AUTH_ORIGIN), {
    method: "POST",
    headers: {
      Authorization: `Basic ${Buffer.from(`${CLIENT_ID}:${CLIENT_SECRET}`).toString("base64")}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams(fields),
  });
}

/**
 * Checks an ID token as PLAN 1.6 says (signature against the published keys, ES256, issuer, audience, expiry) and
 * returns who it's for, and its `nonce` for the caller to check. Throws if any check fails or `sub` or `email` is
 * missing.
 */
async function verifiedIdToken(idToken: string): Promise<{ person: Person; nonce: unknown }> {
  const { payload } = await jwtVerify(idToken, publishedKeys, {
    issuer: AUTH_ORIGIN,
    audience: CLIENT_ID,
    algorithms: ["ES256"],
  });
  const { sub, email, name, nonce } = payload;
  if (typeof sub !== "string" || typeof email !== "string") throw new Error("The ID token has no sub or email");
  return { person: { sub, email, name: typeof name === "string" ? name : email }, nonce };
}

function signInInProgress(request: IncomingMessage): SignInInProgress | null {
  const value = readCookie(request, SIGN_IN_COOKIE);
  if (!value) return null;
  try {
    return JSON.parse(Buffer.from(value, "base64url").toString()) as SignInInProgress;
  } catch {
    return null;
  }
}

/** A path on this app only: never an absolute URL, `//` or `/\`, which browsers treat as another host (PLAN 1.6). */
function safeReturnPath(returnTo: string | null): string {
  return returnTo?.startsWith("/") && !returnTo.startsWith("//") && !returnTo.startsWith("/\\") ? returnTo : "/";
}

/** `FAKE_APP_REFRESH_SECONDS` (short in the tests), never more than the 15 minutes apps must check back within. */
function refreshIntervalSeconds(): number {
  const setting = Number(process.env.FAKE_APP_REFRESH_SECONDS ?? 15 * 60);
  if (!Number.isFinite(setting) || setting <= 0) throw new Error("FAKE_APP_REFRESH_SECONDS must be a positive number");
  return Math.min(setting, 15 * 60);
}

function requireSetting(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`The fake app needs ${name}`);
  return value;
}

function randomToken(): string {
  return randomBytes(32).toString("base64url");
}

function cookie(name: string, value: string, maxAgeSeconds?: number): string {
  const maxAge = maxAgeSeconds === undefined ? "" : `; Max-Age=${maxAgeSeconds}`;
  return `${name}=${value}; Path=/${maxAge}; HttpOnly; Secure; SameSite=Lax`;
}

function clearedCookie(name: string): string {
  return cookie(name, "", 0);
}

function readCookie(request: IncomingMessage, name: string): string | undefined {
  for (const pair of (request.headers.cookie ?? "").split(";")) {
    const [key, ...value] = pair.trim().split("=");
    if (key === name) return value.join("=");
  }
  return undefined;
}

function redirect(response: ServerResponse, location: string, cookies: string[] = []): void {
  response.writeHead(302, { Location: location, "Set-Cookie": cookies });
  response.end();
}

function send(response: ServerResponse, status: number, html: string, cookies: string[] = []): void {
  response.writeHead(status, { "Content-Type": "text/html; charset=utf-8", "Set-Cookie": cookies });
  response.end(html);
}

function page(title: string, body: string): string {
  return `<!doctype html><html lang="en"><head><title>${escapeHtml(title)}</title></head><body><h1>${escapeHtml(title)}</h1>${body}</body></html>`;
}

function escapeHtml(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}
