import type { RegisteredApp } from "~/apps";

import { signOutOfAppWith } from "./app-sessions.server";
import { oauthErrorResponse } from "./oauth-errors.server";

/**
 * Token revocation (RFC 7009): the app signs the person out, revoking the app session its refresh token was issued in
 * (`signOutOfAppWith`). An empty 200 for any
 * token, so it says nothing about tokens it doesn't know: made-up ones, another app's, and access tokens, which
 * aren't stored and expire within 5 minutes anyway.
 */
export async function respondToRevocationRequest(form: FormData, app: RegisteredApp): Promise<Response> {
  const token = form.get("token");
  if (typeof token !== "string") return oauthErrorResponse("invalid_request", "token is required");
  await signOutOfAppWith(token, app.id);
  return new Response(null, { status: 200 });
}
