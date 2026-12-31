import { exports } from "cloudflare:workers";

import { randomDocumentationAddress } from "./browser";

/**
 * A request from an app's server to the Worker, such as to /token or /userinfo, from an IP address of its own, so the
 * rate limits never count the tests' app servers together, as TestBrowser does for people.
 */
export async function fetchFromAppServer(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const request = new Request(input, init);
  request.headers.set("CF-Connecting-IP", randomDocumentationAddress());
  return exports.default.fetch(request);
}
