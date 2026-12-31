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

const CSRF_EXPIRED_MESSAGE = "This form has expired. Go back, reload the page and try again.";

/**
 * Refuses a form POST (403) unless it comes from this origin and carries the browser's CSRF token, checked before
 * reading the body where possible. Returns the parsed form, or 400 when the body isn't a valid form submission.
 */
export async function requireCsrfForm(request: Request): Promise<FormData> {
  const fetchSite = request.headers.get("Sec-Fetch-Site");
  const fromThisOrigin = fetchSite === null || fetchSite === "same-origin";
  const cookieToken = readCookie(request, CSRF_COOKIE);
  if (!fromThisOrigin || !isWellFormedToken(cookieToken)) {
    throw data(CSRF_EXPIRED_MESSAGE, { status: 403 });
  }
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    throw data("Invalid form submission.", { status: 400 });
  }
  const formToken = form.get(CSRF_FIELD);
  if (typeof formToken !== "string" || !(await tokensMatch(cookieToken, formToken))) {
    throw data(CSRF_EXPIRED_MESSAGE, { status: 403 });
  }
  return form;
}
