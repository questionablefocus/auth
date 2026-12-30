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
 *   (signature, issuer, audience, expiry, nonce), starts its own session, and returns to the page.
 */
import { createHash, randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";

import { createRemoteJWKSet, jwtVerify } from "jose";

const PORT = Number(requireSetting("FAKE_APP_PORT"));
const AUTH_ORIGIN = requireSetting("AUTH_ORIGIN");
const CLIENT_SECRET = requireSetting("FAKE_APP_CLIENT_SECRET");
const CLIENT_ID = "fake-app";
const CALLBACK = `http://localhost:${PORT}/auth/callback`;
const SIGN_IN_COOKIE = "__Host-fake_app_sign_in";
const SESSION_COOKIE = "__Host-fake_app_session";

const publishedKeys = createRemoteJWKSet(new URL("/.well-known/jwks.json", AUTH_ORIGIN));
/** Who each session belongs to, in memory: plenty for a test app. */
const sessions = new Map<string, { name: string; email: string; sub: string }>();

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
  if (url.pathname === "/auth/sign-out" && request.method === "POST") {
    sessions.delete(readCookie(request, SESSION_COOKIE) ?? "");
    return redirect(response, "/", [clearedCookie(SESSION_COOKIE)]);
  }
  return showPage(request, url, response);
}

function showPage(request: IncomingMessage, url: URL, response: ServerResponse): void {
  const person = sessions.get(readCookie(request, SESSION_COOKIE) ?? "");
  const body = person
    ? `<p>Signed in as ${escapeHtml(person.name)} (${escapeHtml(person.email)})</p>
       <form method="post" action="/auth/sign-out"><button>Sign out</button></form>`
    : `<p>Not signed in</p>
       <a href="/auth/sign-in?return_to=${encodeURIComponent(url.pathname)}">Sign in</a>`;
  send(response, 200, page(`Fake App: ${url.pathname}`, body));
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
  const tokens = await fetch(new URL("/token", AUTH_ORIGIN), {
    method: "POST",
    headers: {
      Authorization: `Basic ${Buffer.from(`${CLIENT_ID}:${CLIENT_SECRET}`).toString("base64")}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: CALLBACK,
      code_verifier: signIn.codeVerifier,
    }),
  });
  if (!tokens.ok) return send(response, 502, page("Sign-in failed", `<p>/token said ${tokens.status}</p>`));
  const { id_token: idToken } = (await tokens.json()) as { id_token: string };
  const { payload } = await jwtVerify(idToken, publishedKeys, {
    issuer: AUTH_ORIGIN,
    audience: CLIENT_ID,
    algorithms: ["ES256"],
  });
  if (payload.nonce !== signIn.nonce || typeof payload.sub !== "string" || typeof payload.email !== "string") {
    return send(response, 400, page("Sign-in failed", "<p>The ID token isn't for this sign-in</p>"));
  }
  const sessionId = randomToken();
  sessions.set(sessionId, {
    sub: payload.sub,
    email: payload.email,
    name: typeof payload.name === "string" ? payload.name : payload.email,
  });
  redirect(response, signIn.returnTo, [clearedCookie(SIGN_IN_COOKIE), cookie(SESSION_COOKIE, sessionId)]);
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

function send(response: ServerResponse, status: number, html: string): void {
  response.writeHead(status, { "Content-Type": "text/html; charset=utf-8" });
  response.end(html);
}

function page(title: string, body: string): string {
  return `<!doctype html><html lang="en"><head><title>${escapeHtml(title)}</title></head><body><h1>${escapeHtml(title)}</h1>${body}</body></html>`;
}

function escapeHtml(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}
