import { isWithinSignInRateLimit } from "~/lib/rate-limits.server";
import { respondWithUserInfo } from "~/lib/userinfo.server";

import type { Route } from "./+types/userinfo";

/** OIDC UserInfo, by GET or POST (both are required): who the access token's bearer is signed in as. */
export function loader({ request }: Route.LoaderArgs) {
  return userInfoWithinRateLimit(request);
}

export function action({ request }: Route.ActionArgs) {
  return userInfoWithinRateLimit(request);
}

async function userInfoWithinRateLimit(request: Request): Promise<Response> {
  if (!(await isWithinSignInRateLimit(request, "userinfo"))) {
    return Response.json({ error: "too_many_requests" }, { status: 429 });
  }
  return respondWithUserInfo(request);
}
