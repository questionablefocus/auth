import { oauthErrorResponse } from "~/lib/oauth-errors.server";
import { isWithinSignInRateLimit, RATE_LIMIT_WINDOW_SECONDS } from "~/lib/rate-limits.server";
import { respondWithUserInfo } from "~/lib/userinfo.server";

import type { Route } from "./+types/userinfo";

/** OIDC UserInfo, by GET or POST (both are required): who the access token's bearer is signed in as. */
export function loader({ request }: Route.LoaderArgs) {
  return userInfoWithinRateLimit(request);
}

export function action({ request }: Route.ActionArgs) {
  if (request.method !== "POST") {
    return oauthErrorResponse("invalid_request", "Use GET or POST", 405, { Allow: "GET, POST" });
  }
  return userInfoWithinRateLimit(request);
}

async function userInfoWithinRateLimit(request: Request): Promise<Response> {
  if (!(await isWithinSignInRateLimit(request, "userinfo"))) {
    return Response.json(
      { error: "too_many_requests" },
      { status: 429, headers: { "Retry-After": String(RATE_LIMIT_WINDOW_SECONDS) } },
    );
  }
  return respondWithUserInfo(request);
}
