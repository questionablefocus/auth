/**
 * What an app needs to know about its session cookie without loading the client (or its OAuth library): its name,
 * whether a request carries it, and adding a session check's cookies to a response. Published as
 * `@questionablefocus/auth-client/cookies`, for edge caches and for apps whose sign-in may be off.
 */
import { cookieNameOf, readCookie } from "./cookies.ts";

/** The session cookie's name for the app `clientId`, unless the client is given another `sessionCookieName`. */
export function sessionCookieName(clientId: string): string {
  return `__Host-${clientId}_session`;
}

/**
 * Whether the request carries the session cookie `cookieName`, as the client reads it. It says nothing about whether
 * the session is still good, only that the response may be for one person: an edge cache must neither serve nor store
 * a shared page for it.
 */
export function carriesSessionCookie(request: Request, cookieName: string): boolean {
  return Boolean(readCookie(request, cookieName));
}

/**
 * Adds a session check's `Set-Cookie` headers to `response`, except for cookies the response sets itself: a sign-in
 * or sign-out route's own session cookie must win over the session the check refreshed on the way in. Use it in the
 * root middleware, so every response carries them.
 */
export function addSessionCookies(response: Response, headers: Headers): Response {
  const setByTheResponse = new Set(response.headers.getSetCookie().map(cookieNameOf));
  for (const setCookie of headers.getSetCookie()) {
    if (!setByTheResponse.has(cookieNameOf(setCookie))) response.headers.append("Set-Cookie", setCookie);
  }
  return response;
}
