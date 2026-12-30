import { methodNotAllowed, respondToAppServer } from "~/lib/app-server-requests.server";
import { respondToTokenRequest } from "~/lib/token-exchange.server";

import type { Route } from "./+types/token";

/** An app's server redeems an authorization code (PLAN 1.2 step 6) or refreshes its app session. */
export async function action({ request }: Route.ActionArgs) {
  return respondToAppServer(request, "token", async (form, app) => respondToTokenRequest(request, form, app));
}

export function loader() {
  return methodNotAllowed();
}
