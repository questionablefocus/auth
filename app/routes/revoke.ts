import { revokeAppSessionByRefreshToken } from "~/lib/app-sessions.server";
import { authenticatedAppRequest, oauthError } from "~/lib/client-authentication.server";
import { isWithinSignInRateLimit } from "~/lib/rate-limits.server";

import type { Route } from "./+types/revoke";

/**
 * Token revocation (RFC 7009): an app's server signs the person out of the app by revoking its refresh token, which
 * ends the app session. Answers 200 whether or not the token was one, so it says nothing about tokens it doesn't know
 * (including access tokens, which aren't stored and expire within 5 minutes anyway).
 */
export async function action({ request }: Route.ActionArgs) {
  if (request.method !== "POST") return methodNotAllowed();
  if (!(await isWithinSignInRateLimit(request, "revoke"))) {
    return oauthError("invalid_request", "Too many requests from here just now. Try again in a minute.", 429);
  }
  const appRequest = await authenticatedAppRequest(request);
  if ("refusal" in appRequest) return appRequest.refusal;
  const token = appRequest.form.get("token");
  if (typeof token !== "string") return oauthError("invalid_request", "token is required");
  await revokeAppSessionByRefreshToken(token, appRequest.app.id);
  return new Response(null, { status: 200 });
}

export function loader() {
  return methodNotAllowed();
}

function methodNotAllowed(): Response {
  return oauthError("invalid_request", "Use POST", 405, { Allow: "POST" });
}
