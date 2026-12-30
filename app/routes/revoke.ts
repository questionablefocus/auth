import { methodNotAllowed, respondToAppServer } from "~/lib/app-server-requests.server";
import { respondToRevocationRequest } from "~/lib/token-revocation.server";

import type { Route } from "./+types/revoke";

/** An app's server signs the person out of the app by revoking its refresh token (RFC 7009). */
export async function action({ request }: Route.ActionArgs) {
  return respondToAppServer(request, "revoke", respondToRevocationRequest);
}

export function loader() {
  return methodNotAllowed();
}
