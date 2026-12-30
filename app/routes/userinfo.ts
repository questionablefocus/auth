import { respondWithUserInfo } from "~/lib/userinfo.server";

import type { Route } from "./+types/userinfo";

/** OIDC UserInfo, by GET or POST (both are required): who the access token's bearer is signed in as. */
export function loader({ request }: Route.LoaderArgs) {
  return respondWithUserInfo(request);
}

export function action({ request }: Route.ActionArgs) {
  return respondWithUserInfo(request);
}
