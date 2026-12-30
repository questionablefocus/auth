/**
 * Every cookie this service sets. The __Host- prefix makes browsers insist on Secure, Path=/ and no Domain, so no
 * other subdomain can read or plant them.
 */
export const SESSION_COOKIE = "__Host-qf_session";
export const SIGN_IN_COOKIE = "__Host-qf_sign_in";
export const CSRF_COOKIE = "__Host-qf_csrf";

type CookieName = typeof SESSION_COOKIE | typeof SIGN_IN_COOKIE | typeof CSRF_COOKIE;

/** A `Set-Cookie` value. Without `maxAgeSeconds` it lasts until the browser closes. */
export function hostCookie(name: CookieName, value: string, maxAgeSeconds?: number): string {
  const maxAge = maxAgeSeconds === undefined ? "" : `; Max-Age=${maxAgeSeconds}`;
  return `${name}=${value}; Path=/${maxAge}; HttpOnly; Secure; SameSite=Lax`;
}

export function clearedHostCookie(name: CookieName): string {
  return hostCookie(name, "", 0);
}

export function readCookie(request: Request, name: CookieName): string | undefined {
  const header = request.headers.get("Cookie") ?? "";
  for (const pair of header.split(";")) {
    const [key, ...value] = pair.trim().split("=");
    if (key === name) return value.join("=");
  }
  return undefined;
}
