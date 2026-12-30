import { data, redirect } from "react-router";

import { CsrfField } from "~/components/csrf-field";
import { GoogleLogo, MicrosoftLogo } from "~/components/provider-logos";
import { SignInProblem } from "~/components/sign-in-problem";
import {
  authorizeUrl,
  type AuthorizeRequest,
  checkAuthorizeRequest,
  urlAfterSignIn,
} from "~/lib/authorize-request.server";
import { csrfTokenForForms, requireCsrfToken } from "~/lib/csrf.server";
import { requireWithinSignInRateLimit } from "~/lib/rate-limits.server";
import { signedInAccount } from "~/lib/sessions.server";
import { isSignInProvider, SIGN_IN_PROVIDER_NAMES, type SignInProvider } from "~/lib/sign-in-providers";
import { respondToSignInStep, startWorkOSSignIn } from "~/lib/workos-sign-in.server";

import type { Route } from "./+types/sign-in";

export function meta(): Route.MetaDescriptors {
  return [{ title: "Sign in · Questionable Focus" }];
}

export async function loader({ request }: Route.LoaderArgs) {
  const appSignIn = appSignInOnThisPage(request);
  if (await signedInAccount(request)) throw redirect(urlAfterSignIn(appSignIn?.query ?? null));
  const { csrfToken, headers } = csrfTokenForForms(request);
  return data({ csrfToken, appName: appSignIn?.app.name ?? null }, { headers });
}

/** Sends the person to the provider they chose, through WorkOS, or explains why sign-in isn't available. */
export async function action({ request }: Route.ActionArgs) {
  await requireWithinSignInRateLimit(request, "sign-in");
  const form = await request.formData();
  await requireCsrfToken(request, form);
  const provider = form.get("provider");
  if (!isSignInProvider(provider)) throw data("That isn't a provider we sign in with.", { status: 400 });
  const appSignIn = appSignInOnThisPage(request);
  return respondToSignInStep(await startWorkOSSignIn(request, provider, appSignIn?.query ?? null));
}

/**
 * The app sign-in this page is part of, when /authorize sent a signed-out person here: its parameters ride along in
 * the page's URL, which the provider buttons post back to. A link that no longer checks out goes back to /authorize,
 * which explains what's wrong with it.
 */
function appSignInOnThisPage(request: Request): AuthorizeRequest | null {
  const search = new URL(request.url).searchParams;
  if (!search.has("client_id")) return null;
  const check = checkAuthorizeRequest(search);
  if (check.outcome !== "valid") throw redirect(authorizeUrl(search.toString()));
  return check.request;
}

const PROVIDER_BUTTONS: { provider: SignInProvider; Logo: () => React.ReactNode }[] = [
  { provider: "google", Logo: GoogleLogo },
  { provider: "microsoft", Logo: MicrosoftLogo },
];

export default function SignIn({ loaderData, actionData }: Route.ComponentProps) {
  if (actionData?.problem) return <SignInProblem {...actionData} />;

  return (
    <section aria-labelledby="sign-in" className="rounded-2xl border border-stone-200 bg-white p-6 shadow-sm">
      <h1 id="sign-in" className="text-2xl font-semibold">
        {loaderData.appName ? `Sign in to continue to ${loaderData.appName}` : "Sign in to Questionable Focus"}
      </h1>
      <p className="mt-2 text-stone-700">
        One account for every Questionable Focus app. New here? Continuing creates your Questionable Focus account.
      </p>
      <div className="mt-6 flex flex-col gap-3">
        {PROVIDER_BUTTONS.map(({ provider, Logo }) => (
          // A whole-page POST, not a fetch, so the browser follows the redirect to the provider. No `action`: it posts
          // to this page's own URL, with the app sign-in's parameters.
          <form key={provider} method="post">
            <CsrfField token={loaderData.csrfToken} />
            <input type="hidden" name="provider" value={provider} />
            <button
              type="submit"
              className="flex h-12 w-full items-center justify-center gap-3 rounded-lg border border-stone-300 bg-white px-4 font-medium text-stone-900 hover:bg-stone-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-stone-900"
            >
              <Logo />
              Continue with {SIGN_IN_PROVIDER_NAMES[provider]}
            </button>
          </form>
        ))}
      </div>
    </section>
  );
}
