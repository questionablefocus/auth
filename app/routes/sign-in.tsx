import { data, redirect } from "react-router";

import { CsrfField } from "~/components/csrf-field";
import { GoogleLogo, MicrosoftLogo } from "~/components/provider-logos";
import { SignInProblem } from "~/components/sign-in-problem";
import { csrfTokenForForms, requireCsrfToken } from "~/lib/csrf.server";
import { signedInAccount } from "~/lib/sessions.server";
import { SIGN_IN_PROBLEM_STATUS } from "~/lib/sign-in-problem";
import { isSignInProvider, startWorkOSSignIn, workosSignInIsAvailable } from "~/lib/workos-sign-in.server";

import type { Route } from "./+types/sign-in";

export function meta(): Route.MetaDescriptors {
  return [{ title: "Sign in · Questionable Focus" }];
}

export async function loader({ request }: Route.LoaderArgs) {
  if (await signedInAccount(request)) throw redirect("/");
  const { csrfToken, headers } = csrfTokenForForms(request);
  return data({ csrfToken }, { headers });
}

/** Sends the person to the provider they chose, through WorkOS, or explains why sign-in isn't available. */
export async function action({ request }: Route.ActionArgs) {
  const form = await request.formData();
  await requireCsrfToken(request, form);
  const provider = form.get("provider");
  if (!isSignInProvider(provider)) throw data("Unknown provider", { status: 400 });
  if (!workosSignInIsAvailable()) {
    return data({ problem: "not-configured" as const }, { status: SIGN_IN_PROBLEM_STATUS["not-configured"] });
  }
  const { authorizationUrl, signInCookie } = await startWorkOSSignIn(request, provider);
  return redirect(authorizationUrl, { headers: { "Set-Cookie": signInCookie } });
}

export default function SignIn({ loaderData, actionData }: Route.ComponentProps) {
  if (actionData?.problem) return <SignInProblem problem={actionData.problem} />;

  return (
    <section aria-labelledby="sign-in" className="rounded-2xl border border-stone-200 bg-white p-6 shadow-sm">
      <h1 id="sign-in" className="text-2xl font-semibold">
        Sign in to Questionable Focus
      </h1>
      <p className="mt-2 text-stone-700">
        One account for every Questionable Focus app. New here? Continuing creates your Questionable Focus account.
      </p>
      <div className="mt-6 flex flex-col gap-3">
        <ProviderButton provider="google" csrfToken={loaderData.csrfToken} logo={<GoogleLogo />}>
          Continue with Google
        </ProviderButton>
        <ProviderButton provider="microsoft" csrfToken={loaderData.csrfToken} logo={<MicrosoftLogo />}>
          Continue with Microsoft
        </ProviderButton>
      </div>
    </section>
  );
}

/** A whole-page POST, not a fetch, so the browser follows the redirect to the provider. */
function ProviderButton({
  provider,
  csrfToken,
  logo,
  children,
}: {
  provider: "google" | "microsoft";
  csrfToken: string;
  logo: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <form method="post">
      <CsrfField token={csrfToken} />
      <input type="hidden" name="provider" value={provider} />
      <button
        type="submit"
        className="flex h-12 w-full items-center justify-center gap-3 rounded-lg border border-stone-300 bg-white px-4 font-medium text-stone-900 hover:bg-stone-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-stone-900"
      >
        {logo}
        {children}
      </button>
    </form>
  );
}
