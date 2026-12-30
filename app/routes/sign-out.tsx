import { data, redirect } from "react-router";

import { AccountSummary } from "~/components/account-summary";
import { CsrfField } from "~/components/csrf-field";
import { csrfTokenForForms, requireCsrfToken } from "~/lib/csrf.server";
import { type SignedInAccount, signedInAccount } from "~/lib/sessions.server";
import { checkSignOutRequest } from "~/lib/sign-out-request.server";
import { signOutThisBrowser } from "~/lib/workos-sign-in.server";

import type { Route } from "./+types/sign-out";

export function meta(): Route.MetaDescriptors {
  return [{ title: "Sign out · Questionable Focus" }];
}

/**
 * "Sign out of all Questionable Focus apps?" (the end-session endpoint): apps link here from their signed-out page, with
 * `client_id` and a registered `post_logout_redirect_uri` to come back to. A person already signed out goes straight
 * back.
 */
export async function loader({ request }: Route.LoaderArgs) {
  const signOut = checkSignOutRequest(new URL(request.url).searchParams);
  if (signOut.outcome === "invalid") return invalidLinkPage();
  const account = await signedInAccount(request);
  if (!account) return redirect(signOut.returnTo);
  const { csrfToken, headers } = csrfTokenForForms(request);
  return data({ view: "confirm", account, appName: signOut.appName, returnTo: signOut.returnTo, csrfToken } as const, {
    headers,
  });
}

/**
 * Signs out of all apps: ends this browser's auth session and every app session from it, then goes back to the app
 * (or the account page). The account page's sign-out posts here too.
 */
export async function action({ request }: Route.ActionArgs) {
  await requireCsrfToken(request, await request.formData());
  const signOut = checkSignOutRequest(new URL(request.url).searchParams);
  if (signOut.outcome === "invalid") return invalidLinkPage();
  return redirect(signOut.returnTo, { headers: { "Set-Cookie": await signOutThisBrowser(request) } });
}

function invalidLinkPage() {
  return data({ view: "invalid-link" } as const, { status: 400 });
}

export default function SignOut({ loaderData, actionData }: Route.ComponentProps) {
  const page = actionData ?? loaderData;
  return page.view === "confirm" ? <ConfirmPage {...page} /> : <InvalidLinkPage />;
}

const CARD = "rounded-2xl border border-stone-200 bg-white p-6 shadow-sm";

function ConfirmPage({
  account,
  appName,
  returnTo,
  csrfToken,
}: {
  account: SignedInAccount;
  appName: string | null;
  returnTo: string;
  csrfToken: string;
}) {
  return (
    <section aria-labelledby="sign-out" className={CARD}>
      <h1 id="sign-out" className="text-2xl font-semibold">
        Sign out of all Questionable Focus apps?
      </h1>
      <p className="mt-2 text-stone-700">
        You'll be signed out here, and every Questionable Focus app you've signed in to on this device will sign you out
        within 15 minutes.
      </p>
      <AccountSummary account={account} />
      {/* No `action`: it posts to this page's own URL, with the app's parameters. */}
      <form method="post" className="mt-8">
        <CsrfField token={csrfToken} />
        <button
          type="submit"
          className="h-12 w-full rounded-lg bg-stone-900 px-5 font-medium text-white hover:bg-stone-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-stone-900"
        >
          Sign out of all apps
        </button>
      </form>
      <a href={returnTo} className="mt-4 inline-flex font-medium underline underline-offset-4">
        {appName ? `Stay signed in and go back to ${appName}` : "Stay signed in"}
      </a>
    </section>
  );
}

function InvalidLinkPage() {
  return (
    <section aria-labelledby="invalid-link" className={CARD}>
      <h1 id="invalid-link" className="text-2xl font-semibold">
        This sign-out link isn't right
      </h1>
      <p className="mt-2 text-stone-700">
        It didn't come from an app that signs in with Questionable Focus, or it has been changed. You haven't been
        signed out. Go back to the app and try again from there.
      </p>
    </section>
  );
}
