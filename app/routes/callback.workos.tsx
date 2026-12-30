import { data, redirect } from "react-router";

import { SignInProblem } from "~/components/sign-in-problem";
import { clearedSignInCookie } from "~/lib/pending-sign-ins.server";
import { SIGN_IN_PROBLEM_STATUS } from "~/lib/sign-in-problem";
import { finishWorkOSSignIn } from "~/lib/workos-sign-in.server";

import type { Route } from "./+types/callback.workos";

export function meta(): Route.MetaDescriptors {
  return [{ title: "Signing in · Questionable Focus" }];
}

/** Where WorkOS sends the person back. Signs them in and shows their account, or explains what went wrong. */
export async function loader({ request }: Route.LoaderArgs) {
  const result = await finishWorkOSSignIn(request);
  const headers = new Headers([["Set-Cookie", clearedSignInCookie]]);
  if ("problem" in result) {
    return data({ problem: result.problem }, { status: SIGN_IN_PROBLEM_STATUS[result.problem], headers });
  }
  headers.append("Set-Cookie", result.sessionCookie);
  throw redirect("/", { headers });
}

export default function WorkOSCallback({ loaderData }: Route.ComponentProps) {
  return <SignInProblem problem={loaderData.problem} />;
}
