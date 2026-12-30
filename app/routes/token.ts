import { isWithinSignInRateLimit } from "~/lib/rate-limits.server";
import { exchangeAuthorizationCode, tokenError } from "~/lib/token-exchange.server";

import type { Route } from "./+types/token";

/** An app's server exchanges an authorization code for an ID token (PLAN 1.2 step 6). */
export async function action({ request }: Route.ActionArgs) {
  if (request.method !== "POST") return methodNotAllowed();
  if (!(await isWithinSignInRateLimit(request, "token"))) {
    return tokenError("invalid_request", "Too many requests from here just now. Try again in a minute.", 429);
  }
  return exchangeAuthorizationCode(request);
}

export function loader() {
  return methodNotAllowed();
}

function methodNotAllowed(): Response {
  return Response.json(
    { error: "invalid_request", error_description: "Use POST" },
    { status: 405, headers: { Allow: "POST" } },
  );
}
