import { data, redirect } from "react-router";

import { AccountSummary } from "~/components/account-summary";
import { CARD, InvalidLinkPage, PRIMARY_BUTTON } from "~/components/card";
import { CsrfField } from "~/components/csrf-field";
import { csrfTokenForForms, requireCsrfForm } from "~/lib/csrf.server";
import { requireWithinSignInRateLimit } from "~/lib/rate-limits.server";
import { type SignedInAccount, signedInAccount } from "~/lib/sessions.server";
import { type BackToApp, checkSignOutRequest } from "~/lib/sign-out-request.server";
import { signOutThisBrowser } from "~/lib/sign-out.server";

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
  if (!account) return redirect(signOut.backToApp?.afterSigningOut ?? "/");
  const { csrfToken, headers } = csrfTokenForForms(request);
  return data({ view: "confirm", account, backToApp: signOut.backToApp, csrfToken } as const, { headers });
}

/**
 * Signs out of all apps: ends this browser's auth session and every app session from it, then goes back to the app
 * (or the account page). The account page's sign-out posts here too.
 */
export async function action({ request }: Route.ActionArgs) {
  await requireWithinSignInRateLimit(request, "sign-out");
  await requireCsrfForm(request);
  const signOut = checkSignOutRequest(new URL(request.url).searchParams);
  if (signOut.outcome === "invalid") return invalidLinkPage();
  const cookies = await signOutThisBrowser(request);
  const headers = new Headers();
  for (const cookie of cookies) headers.append("Set-Cookie", cookie);
  return redirect(signOut.backToApp?.afterSigningOut ?? "/", { headers });
}

function invalidLinkPage() {
  return data({ view: "invalid-link" } as const, { status: 400 });
}

export default function SignOut({ loaderData, actionData }: Route.ComponentProps) {
  const page = actionData ?? loaderData;
  if (page.view === "confirm") return <ConfirmPage {...page} />;
  return (
    <InvalidLinkPage heading="This sign-out link isn't right">
      It didn't come from an app that signs in with Questionable Focus, or it has been changed. You haven't been signed
      out. Go back to the app and try again from there.
    </InvalidLinkPage>
  );
}

function ConfirmPage({
  account,
  backToApp,
  csrfToken,
}: {
  account: SignedInAccount;
  backToApp: BackToApp | null;
  csrfToken: string;
}) {
  return (
    <section aria-labelledby="sign-out" className={CARD}>
      <h1 id="sign-out" className="text-2xl font-semibold">
        Sign out of all Questionable Focus apps?
      </h1>
      <p className="mt-2 text-stone-700">
        You'll be signed out here, and every Questionable Focus app you've signed in to in this browser will sign you
        out within 15 minutes.
      </p>
      <AccountSummary account={account} />
      {/* No `action`: it posts to this page's own URL, with the app's parameters. */}
      <form method="post" className="mt-8">
        <CsrfField token={csrfToken} />
        <button type="submit" className={`w-full ${PRIMARY_BUTTON}`}>
          Sign out of all apps
        </button>
      </form>
      <a
        href={backToApp?.withoutSigningOut ?? "/"}
        className="mt-4 inline-flex font-medium underline underline-offset-4"
      >
        {backToApp ? `Stay signed in and go back to ${backToApp.appName}` : "Stay signed in"}
      </a>
    </section>
  );
}
