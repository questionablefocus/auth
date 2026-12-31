import { env } from "cloudflare:workers";
import { data, Link, redirect } from "react-router";

import { appEnvironmentFrom, findApp } from "~/apps";
import { AccountSummary } from "~/components/account-summary";
import { CARD } from "~/components/card";
import { CsrfField } from "~/components/csrf-field";
import { DashboardAppLists } from "~/components/dashboard-apps";
import { signOutOfAppInThisBrowser } from "~/lib/app-sign-ins.server";
import { csrfTokenForForms, requireCsrfToken } from "~/lib/csrf.server";
import { type DashboardApps, dashboardApps } from "~/lib/dashboard.server";
import { type SignedInAccount, signedInSession } from "~/lib/sessions.server";

import type { Route } from "./+types/home";

export function meta(): Route.MetaDescriptors {
  return [
    { title: "Questionable Focus account" },
    { name: "description", content: "One account for every Questionable Focus app." },
  ];
}

/** For someone signed in, their account and their apps (the "Your apps" dashboard); for anyone else, how to sign in. */
export async function loader({ request }: Route.LoaderArgs) {
  const session = await signedInSession(request);
  if (!session) return { signedIn: null };
  const { csrfToken, headers } = csrfTokenForForms(request);
  const apps = await dashboardApps(session);
  return data({ signedIn: { account: session.account, apps, csrfToken } }, { headers });
}

/**
 * "Sign out of <app>": signs this browser out of one app, leaving the person signed in here and to their other apps.
 * Someone no longer signed in here just sees the page again.
 */
export async function action({ request }: Route.ActionArgs) {
  const form = await request.formData();
  await requireCsrfToken(request, form);
  const session = await signedInSession(request);
  if (!session) return redirect("/");
  const appId = form.get("app");
  const app = typeof appId === "string" ? findApp(appId, appEnvironmentFrom(env.APP_ENVIRONMENT)) : undefined;
  if (!app) throw data("That isn't an app you can sign out of.", { status: 400 });
  await signOutOfAppInThisBrowser(app, session);
  return { signedOutOf: app.id };
}

export default function Home({ loaderData: { signedIn }, actionData }: Route.ComponentProps) {
  return signedIn ? <AccountPage {...signedIn} signedOutOf={actionData?.signedOutOf ?? null} /> : <SignedOutPage />;
}

function AccountPage({
  account,
  apps,
  csrfToken,
  signedOutOf,
}: {
  account: SignedInAccount;
  apps: DashboardApps;
  csrfToken: string;
  signedOutOf: string | null;
}) {
  return (
    <>
      <AccountSection account={account} csrfToken={csrfToken} />
      <DashboardAppLists apps={apps} csrfToken={csrfToken} signedOutOf={signedOutOf} />
    </>
  );
}

function AccountSection({ account, csrfToken }: { account: SignedInAccount; csrfToken: string }) {
  return (
    <section aria-labelledby="account" className={CARD}>
      <h1 id="account" className="text-2xl font-semibold">
        Your account
      </h1>
      <AccountSummary account={account} />
      <form method="post" action="/sign-out" className="mt-8">
        <CsrfField token={csrfToken} />
        <button
          type="submit"
          className="h-11 rounded-lg border border-stone-300 bg-white px-5 font-medium hover:bg-stone-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-stone-900"
        >
          Sign out of all apps
        </button>
        <p className="mt-2 text-sm text-stone-600">
          Signs you out here and, within 15 minutes, of every Questionable Focus app in this browser.
        </p>
      </form>
    </section>
  );
}

function SignedOutPage() {
  return (
    <section aria-labelledby="signed-out" className={CARD}>
      <h1 id="signed-out" className="text-2xl font-semibold">
        Questionable Focus account
      </h1>
      <p className="mt-2 text-stone-700">
        One account for every Questionable Focus app. Sign in with Google or Microsoft to see yours, or to create one.
      </p>
      <Link
        to="/sign-in"
        className="mt-6 inline-flex h-11 items-center rounded-lg bg-stone-900 px-5 font-medium text-white hover:bg-stone-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-stone-900"
      >
        Sign in
      </Link>
    </section>
  );
}
