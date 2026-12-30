import { redirect } from "react-router";

import { requireCsrfToken } from "~/lib/csrf.server";
import { clearedSessionCookie, revokeSessionInCookie } from "~/lib/sessions.server";
import { revokeWorkOSSessionInBackground } from "~/lib/workos-sign-in.server";

/** Signs this browser out: revokes its session, clears the cookie, and ends the WorkOS session in the background. */
export async function action({ request }: { request: Request }) {
  await requireCsrfToken(request, await request.formData());
  const revoked = await revokeSessionInCookie(request);
  if (revoked?.workosSessionId) revokeWorkOSSessionInBackground(revoked.workosSessionId);
  return redirect("/", { headers: { "Set-Cookie": clearedSessionCookie } });
}

export function loader() {
  return redirect("/");
}
