import { SignInProblem } from "~/components/sign-in-problem";
import { finishWorkOSSignIn, respondToSignInStep } from "~/lib/workos-sign-in.server";

import type { Route } from "./+types/callback.workos";

export function meta(): Route.MetaDescriptors {
  return [{ title: "Signing in · Questionable Focus" }];
}

/** Where WorkOS sends the person back. Signs them in and shows their account, or explains what went wrong. */
export async function loader({ request }: Route.LoaderArgs) {
  return respondToSignInStep(await finishWorkOSSignIn(request));
}

export default function WorkOSCallback({ loaderData }: Route.ComponentProps) {
  return <SignInProblem problem={loaderData.problem} />;
}
