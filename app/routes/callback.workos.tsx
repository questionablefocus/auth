import { SignInProblem } from "~/components/sign-in-problem";
import { requireWithinSignInRateLimit } from "~/lib/rate-limits.server";
import { finishWorkOSSignIn, respondToSignInStep } from "~/lib/workos-sign-in.server";

import type { Route } from "./+types/callback.workos";

export function meta({ loaderData }: Route.MetaArgs): Route.MetaDescriptors {
  const title = loaderData?.problem ? "Sign-in problem · Questionable Focus" : "Signing in · Questionable Focus";
  return [{ title }];
}

/** Where WorkOS sends the person back. Signs them in and shows their account, or explains what went wrong. */
export async function loader({ request }: Route.LoaderArgs) {
  await requireWithinSignInRateLimit(request, "callback");
  return respondToSignInStep(await finishWorkOSSignIn(request));
}

export default function WorkOSCallback({ loaderData }: Route.ComponentProps) {
  return <SignInProblem {...loaderData} />;
}
