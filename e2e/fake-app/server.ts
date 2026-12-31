/**
 * A minimal app that signs people in through the auth service with the shared client (packages/client), as a real app
 * does, for the end-to-end tests. It's a plain Node server that Playwright starts (playwright.config.ts), never part
 * of the Worker, so production can't reach it; the auth service only knows it as `fake-app` in development.
 *
 * - Any page shows who's signed in, or a "Sign in" link that remembers the page.
 * - `/auth/sign-in`, `/auth/callback`, `POST /auth/sign-out` and `POST /auth/sign-out-of-all-apps` are the client's
 *   routes, as docs/integrating-an-app.md sets them up.
 * - Every page reads the session, which the client checks with the auth service once it's older than
 *   `FAKE_APP_REFRESH_SECONDS` (short in the tests).
 * - Signed-in pages offer "Sign out" (of this app) and "Sign out of all apps", and `/signed-out` offers the second,
 *   which goes on to the auth service's "Sign out of all Questionable Focus apps?" page.
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { Readable } from "node:stream";

import { createAuthClient, SignInError } from "@questionablefocus/auth-client";

const PORT = Number(requireSetting("FAKE_APP_PORT"));
const ORIGIN = `http://localhost:${PORT}`;

const auth = createAuthClient({
  issuer: requireSetting("AUTH_ORIGIN"),
  clientId: "fake-app",
  clientSecret: requireSetting("FAKE_APP_CLIENT_SECRET"),
  refreshAfterSeconds: Number(process.env.FAKE_APP_REFRESH_SECONDS ?? 15 * 60),
});

createServer((incoming, outgoing) => {
  respond(incoming, outgoing).catch((error: unknown) => {
    console.error("The fake app failed", error);
    outgoing.writeHead(500).end("The fake app couldn't finish that.");
  });
  // Loopback only, so nothing else on the network can reach it (and macOS doesn't ask to let it through the firewall).
}).listen(PORT, "127.0.0.1", () => console.log(`Fake app on ${ORIGIN}`));

async function respond(incoming: IncomingMessage, outgoing: ServerResponse): Promise<void> {
  const response = await handle(asRequest(incoming));
  const headers = Object.fromEntries(response.headers);
  delete headers["set-cookie"];
  outgoing.writeHead(response.status, { ...headers, "Set-Cookie": response.headers.getSetCookie() });
  outgoing.end(Buffer.from(await response.arrayBuffer()));
}

async function handle(request: Request): Promise<Response> {
  const { pathname } = new URL(request.url);
  if (pathname === "/health") return new Response("ok");
  if (pathname === "/auth/sign-in") return auth.signIn(request);
  if (pathname === "/auth/callback") return finishSignIn(request);
  if (pathname === "/auth/sign-out" && request.method === "POST") {
    return auth.signOut(request, { redirectTo: "/signed-out" });
  }
  if (pathname === "/auth/sign-out-of-all-apps" && request.method === "POST") return auth.signOutOfAllApps(request);
  if (pathname === "/signed-out") return signedOutPage();
  return anyPage(request);
}

async function finishSignIn(request: Request): Promise<Response> {
  try {
    return (await auth.handleCallback(request)).response;
  } catch (error) {
    if (!(error instanceof SignInError)) throw error;
    return page("Sign-in failed", `<p>${escapeHtml(error.problem)}</p>`, { status: 400 });
  }
}

async function anyPage(request: Request): Promise<Response> {
  const { pathname } = new URL(request.url);
  const { session, headers } = await auth.getSession(request);
  const body = session
    ? `<p>Signed in as ${escapeHtml(session.name ?? session.email)} (${escapeHtml(session.email)})</p>
       <form method="post" action="/auth/sign-out"><button>Sign out</button></form>
       ${SIGN_OUT_OF_ALL_APPS_FORM}`
    : `<p>Not signed in</p>
       <a href="/auth/sign-in?return_to=${encodeURIComponent(pathname)}">Sign in</a>`;
  return page(`Fake App: ${pathname}`, body, { headers });
}

const SIGN_OUT_OF_ALL_APPS_FORM = `<form method="post" action="/auth/sign-out-of-all-apps"><button>Sign out of all apps</button></form>`;

function signedOutPage(): Response {
  return page(
    "You've signed out of Fake App",
    `<a href="/auth/sign-in?return_to=%2F">Sign in again</a>
     <p>Signed in to other Questionable Focus apps too?</p>${SIGN_OUT_OF_ALL_APPS_FORM}`,
  );
}

/** The Node request as a Fetch API `Request`, which the client takes. */
function asRequest(incoming: IncomingMessage): Request {
  const headers = new Headers();
  for (const [name, value] of Object.entries(incoming.headers)) {
    for (const each of [value ?? []].flat()) headers.append(name, each);
  }
  const hasBody = incoming.method !== "GET" && incoming.method !== "HEAD";
  return new Request(new URL(incoming.url ?? "/", ORIGIN), {
    method: incoming.method,
    headers,
    body: hasBody ? (Readable.toWeb(incoming) as ReadableStream) : undefined,
    duplex: "half",
  } as RequestInit);
}

function page(title: string, body: string, init: ResponseInit = {}): Response {
  const headers = new Headers(init.headers);
  headers.set("Content-Type", "text/html; charset=utf-8");
  const html = `<!doctype html><html lang="en"><head><title>${escapeHtml(title)}</title></head><body><h1>${escapeHtml(title)}</h1>${body}</body></html>`;
  return new Response(html, { ...init, headers });
}

function requireSetting(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`The fake app needs ${name}`);
  return value;
}

function escapeHtml(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}
