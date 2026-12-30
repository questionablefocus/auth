/** Reading and writing cookie headers, shared by the client, its light entry and the testing kit. */

/** The value of the cookie `name` the request carries, if it carries one. */
export function readCookie(request: Request, name: string): string | undefined {
  for (const pair of (request.headers.get("Cookie") ?? "").split(";")) {
    const [key, ...value] = pair.trim().split("=");
    if (key === name) return value.join("=");
  }
  return undefined;
}

/** The name of the cookie a `Set-Cookie` header sets. */
export function cookieNameOf(setCookie: string): string {
  return setCookie.slice(0, setCookie.indexOf("=")).trim();
}

/** A `Set-Cookie` header for one of the app's cookies: `HttpOnly`, `Secure`, `SameSite=Lax`, for the whole site. */
export function cookie(name: string, value: string, maxAgeSeconds: number): string {
  return `${name}=${value}; Path=/; Max-Age=${maxAgeSeconds}; HttpOnly; Secure; SameSite=Lax`;
}
