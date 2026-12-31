import { createRequestHandler } from "react-router";

import { RATE_LIMIT_WINDOW_SECONDS } from "~/lib/rate-limits.server";

const handleRequest = createRequestHandler(() => import("virtual:react-router/server-build"), import.meta.env.MODE);

/**
 * On every response the Worker gives (static assets are served before it). No page may be framed, so the "Continue
 * to …" page can't be clickjacked. Responses default to `Cache-Control: no-store` unless a route sets its own (public
 * `.well-known/*` metadata). Referrers stay on this origin: other sites never see a URL carrying a code or state, while
 * our own form posts keep a real `Origin` header, which React Router's action CSRF check needs (`no-referrer` would
 * send `Origin: null` and abort every action).
 */
const SECURITY_HEADERS = {
  "Content-Security-Policy": "frame-ancestors 'none'; base-uri 'none'; object-src 'none'",
  "Referrer-Policy": "same-origin",
  "X-Content-Type-Options": "nosniff",
};

function withSecurityHeaders(request: Request, response: Response): Response {
  const secured = new Response(response.body, response);
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) secured.headers.set(name, value);
  if (!secured.headers.has("Cache-Control")) secured.headers.set("Cache-Control", "no-store");
  if (secured.status === 429 && !secured.headers.has("Retry-After")) {
    secured.headers.set("Retry-After", String(RATE_LIMIT_WINDOW_SECONDS));
  }
  if (new URL(request.url).protocol === "https:") {
    secured.headers.set("Strict-Transport-Security", "max-age=63072000; includeSubDomains");
  }
  return secured;
}

export default {
  async fetch(request) {
    return withSecurityHeaders(request, await handleRequest(request));
  },
} satisfies ExportedHandler<Env>;
