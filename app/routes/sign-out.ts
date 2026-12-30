import { redirect } from "react-router";

import { requireCsrfToken } from "~/lib/csrf.server";
import { signOutThisBrowser } from "~/lib/workos-sign-in.server";

import type { Route } from "./+types/sign-out";

/** Signs this browser out: revokes its session, clears the cookie, and ends the WorkOS session in the background. */
export async function action({ request }: Route.ActionArgs) {
  await requireCsrfToken(request, await request.formData());
  return redirect("/", { headers: { "Set-Cookie": await signOutThisBrowser(request) } });
}

export function loader() {
  return redirect("/");
}
