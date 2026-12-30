import { oauthError } from "~/lib/client-authentication.server";
import { isWithinSignInRateLimit } from "~/lib/rate-limits.server";
import { respondToTokenRequest } from "~/lib/token-exchange.server";

import type { Route } from "./+types/token";

/** An app's server redeems an authorization code (PLAN 1.2 step 6) or refreshes its app session. */
export async function action({ request }: Route.ActionArgs) {
  if (request.method !== "POST") return methodNotAllowed();
  if (!(await isWithinSignInRateLimit(request, "token"))) {
    return oauthError("invalid_request", "Too many requests from here just now. Try again in a minute.", 429);
  }
  return respondToTokenRequest(request);
}

export function loader() {
  return methodNotAllowed();
}

function methodNotAllowed(): Response {
  return oauthError("invalid_request", "Use POST", 405, { Allow: "POST" });
}
