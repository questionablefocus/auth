import { data } from "react-router";

import { CSRF_COOKIE, hostCookie, readCookie } from "./cookies.server";
import { CSRF_FIELD } from "./csrf";
import { isWellFormedToken, newToken, tokensMatch } from "./tokens.server";

/**
 * The CSRF token for a page's forms (double-submit: the same random value in a __Host- cookie and in the form). Reuses
 * the browser's token, or makes one and returns the cookie to set.
 */
export function csrfTokenForForms(request: Request): { csrfToken: string; headers: HeadersInit } {
  const existing = readCookie(request, CSRF_COOKIE);
  if (isWellFormedToken(existing)) return { csrfToken: existing, headers: {} };
  const csrfToken = newToken();
  return { csrfToken, headers: { "Set-Cookie": hostCookie(CSRF_COOKIE, csrfToken) } };
}

/**
 * Refuses a form POST (403) unless it comes from this site and carries the browser's CSRF token. Another site can
 * make a browser POST here, but can neither read nor set a __Host- cookie on this host.
 */
export async function requireCsrfToken(request: Request, form: FormData): Promise<void> {
  const cookieToken = readCookie(request, CSRF_COOKIE);
  const formToken = form.get(CSRF_FIELD);
  const fromThisSite = request.headers.get("Sec-Fetch-Site") !== "cross-site";
  if (
    !fromThisSite ||
    !isWellFormedToken(cookieToken) ||
    typeof formToken !== "string" ||
    !(await tokensMatch(cookieToken, formToken))
  ) {
    throw data("This form has expired. Go back, reload the page and try again.", { status: 403 });
  }
}
