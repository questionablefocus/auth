import { createRequestHandler } from "react-router";

import { RATE_LIMITED_HEADERS } from "~/lib/rate-limits.server";

const handleRequest = createRequestHandler(() => import("virtual:react-router/server-build"), import.meta.env.MODE);

/**
 * On every response the Worker gives (static assets are served before it). No page may be framed, so the "Continue
 * to …" page can't be clickjacked. Referrers stay on this origin: other sites never see a URL carrying a code or state,
 * while our own form posts keep a real `Origin` header, which React Router's action CSRF check needs (`no-referrer`
 * would send `Origin: null` and abort every action). Browsers ignore HSTS sent over plain HTTP, so it's always set.
 */
const SECURITY_HEADERS = {
  "Content-Security-Policy": "frame-ancestors 'none'; base-uri 'none'; object-src 'none'",
  "Referrer-Policy": "same-origin",
  "Strict-Transport-Security": "max-age=63072000; includeSubDomains",
  "X-Content-Type-Options": "nosniff",
};

/**
 * The security headers; `Cache-Control: no-store` unless a route set its own (public `.well-known/*` metadata); and
 * `Retry-After` on a 429 that lost it, because React Router's error boundary drops the headers of a 429 a page's
 * loader or action throws.
 */
function withResponseDefaults(response: Response): Response {
  const secured = new Response(response.body, response);
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) secured.headers.set(name, value);
  if (!secured.headers.has("Cache-Control")) secured.headers.set("Cache-Control", "no-store");
  if (secured.status === 429 && !secured.headers.has("Retry-After")) {
    for (const [name, value] of Object.entries(RATE_LIMITED_HEADERS)) secured.headers.set(name, value);
  }
  return secured;
}

export default {
  async fetch(request) {
    return withResponseDefaults(await handleRequest(request));
  },
} satisfies ExportedHandler<Env>;
