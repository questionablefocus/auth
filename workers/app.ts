import { createRequestHandler } from "react-router";

const handleRequest = createRequestHandler(() => import("virtual:react-router/server-build"), import.meta.env.MODE);

/**
 * On every response the Worker gives (static assets are served before it). No page may be framed, so the "Continue
 * to …" page can't be clickjacked. Every page carries per-person state or is part of a sign-in, so none is ever
 * stored by the browser or the edge.
 */
const SECURITY_HEADERS = {
  "Content-Security-Policy": "frame-ancestors 'none'; base-uri 'none'; object-src 'none'",
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
};

function withSecurityHeaders(response: Response): Response {
  const secured = new Response(response.body, response);
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) secured.headers.set(name, value);
  return secured;
}

export default {
  async fetch(request) {
    return withSecurityHeaders(await handleRequest(request));
  },
} satisfies ExportedHandler<Env>;
