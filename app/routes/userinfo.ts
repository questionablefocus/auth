import { oauthErrorResponse } from "~/lib/oauth-errors.server";
import { isWithinRateLimit, RATE_LIMITED_HEADERS } from "~/lib/rate-limits.server";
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
  if (!(await isWithinRateLimit(request, "userinfo"))) {
    return Response.json({ error: "too_many_requests" }, { status: 429, headers: RATE_LIMITED_HEADERS });
  }
  return respondWithUserInfo(request);
}
