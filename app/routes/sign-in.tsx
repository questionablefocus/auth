import { data, redirect } from "react-router";

import { CsrfField } from "~/components/csrf-field";
import { GoogleLogo, MicrosoftLogo } from "~/components/provider-logos";
import { SignInProblem } from "~/components/sign-in-problem";
import { csrfTokenForForms, requireCsrfToken } from "~/lib/csrf.server";
import { signedInAccount } from "~/lib/sessions.server";
import { isSignInProvider, type SignInProvider } from "~/lib/sign-in-providers";
import { respondToSignInStep, startWorkOSSignIn } from "~/lib/workos-sign-in.server";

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
  if (!isSignInProvider(provider)) throw data("That isn't a provider we sign in with.", { status: 400 });
  return respondToSignInStep(await startWorkOSSignIn(request, provider));
}

const PROVIDER_BUTTONS: { provider: SignInProvider; label: string; Logo: () => React.ReactNode }[] = [
  { provider: "google", label: "Continue with Google", Logo: GoogleLogo },
  { provider: "microsoft", label: "Continue with Microsoft", Logo: MicrosoftLogo },
];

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
        {PROVIDER_BUTTONS.map(({ provider, label, Logo }) => (
          // A whole-page POST, not a fetch, so the browser follows the redirect to the provider.
          <form key={provider} method="post">
            <CsrfField token={loaderData.csrfToken} />
            <input type="hidden" name="provider" value={provider} />
            <button
              type="submit"
              className="flex h-12 w-full items-center justify-center gap-3 rounded-lg border border-stone-300 bg-white px-4 font-medium text-stone-900 hover:bg-stone-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-stone-900"
            >
              <Logo />
              {label}
            </button>
          </form>
        ))}
      </div>
    </section>
  );
}
