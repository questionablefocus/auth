import { data, redirect } from "react-router";

import { AccountSummary } from "~/components/account-summary";
import { CsrfField } from "~/components/csrf-field";
import { continueToApp, hasUsedApp, mayUseApp } from "~/lib/app-sign-ins.server";
import {
  type AuthorizeRequest,
  type AuthorizeRequestCheck,
  checkAuthorizeRequest,
  signInUrlFor,
} from "~/lib/authorize-request.server";
import { csrfTokenForForms, requireCsrfToken } from "~/lib/csrf.server";
import { requireWithinSignInRateLimit } from "~/lib/rate-limits.server";
import { type SignedInAccount, type SignedInSession, signedInSession } from "~/lib/sessions.server";
import { signOutThisBrowser } from "~/lib/workos-sign-in.server";

import type { Route } from "./+types/authorize";

export function meta(): Route.MetaDescriptors {
  return [{ title: "Continue · Questionable Focus" }];
}

/**
 * An app sends a person here to sign in (PLAN 1.2). Signed out: they sign in first, and come back. Signed in: a person
 * who has used the app before goes straight back to it with a code; otherwise they're asked "Continue to <app> as …?".
 */
export async function loader({ request }: Route.LoaderArgs) {
  await requireWithinSignInRateLimit(request, "authorize");
  const check = checkAuthorizeRequest(new URL(request.url).searchParams);
  if (check.outcome !== "valid") return refuseAuthorizeRequest(check);
  const appSignIn = check.request;
  const session = await signedInSession(request);
  if (!session) return redirect(signInUrlFor(appSignIn));
  if (!(await mayUseApp(appSignIn.app, session.accountId))) return noAccessPage(appSignIn, session, request);
  if (await hasUsedApp(appSignIn.app, session.accountId)) return redirect(await continueToApp(session, appSignIn));

  const { csrfToken, headers } = csrfTokenForForms(request);
  return data({ page: "continue", appName: appSignIn.app.name, account: session.account, csrfToken } as const, {
    headers,
  });
}

/** "Continue" signs the person in to the app; "Not you?" signs them out here and starts signing in again. */
export async function action({ request }: Route.ActionArgs) {
  await requireWithinSignInRateLimit(request, "authorize");
  const form = await request.formData();
  await requireCsrfToken(request, form);
  const check = checkAuthorizeRequest(new URL(request.url).searchParams);
  if (check.outcome !== "valid") return refuseAuthorizeRequest(check);
  const appSignIn = check.request;
  if (form.get("intent") === "not-you") {
    return redirect(signInUrlFor(appSignIn), { headers: { "Set-Cookie": await signOutThisBrowser(request) } });
  }
  const session = await signedInSession(request);
  if (!session) return redirect(signInUrlFor(appSignIn));
  if (!(await mayUseApp(appSignIn.app, session.accountId))) return noAccessPage(appSignIn, session, request);
  return redirect(await continueToApp(session, appSignIn));
}

/**
 * A link from no registered app, or to a callback the app hasn't registered, is refused on our own page and never
 * redirected anywhere. Other problems go back to the app as an OAuth error.
 */
function refuseAuthorizeRequest(check: Exclude<AuthorizeRequestCheck, { outcome: "valid" }>) {
  if (check.outcome === "error") return redirect(check.redirectTo);
  return data({ page: "invalid-link" } as const, { status: 400 });
}

/** Q1: an account the app doesn't allow is told so here, rather than sent to the app with its details. */
function noAccessPage(appSignIn: AuthorizeRequest, session: SignedInSession, request: Request) {
  const { csrfToken, headers } = csrfTokenForForms(request);
  const { name: appName, homeUrl } = appSignIn.app;
  return data({ page: "no-access", appName, homeUrl, account: session.account, csrfToken } as const, {
    status: 403,
    headers,
  });
}

export default function Authorize({ loaderData, actionData }: Route.ComponentProps) {
  const page = actionData ?? loaderData;
  if (page.page === "invalid-link") return <InvalidLinkPage />;
  if (page.page === "no-access") return <NoAccessPage {...page} />;
  return <ContinuePage {...page} />;
}

const CARD = "rounded-2xl border border-stone-200 bg-white p-6 shadow-sm";
const PRIMARY_BUTTON =
  "h-12 rounded-lg bg-stone-900 px-5 font-medium text-white hover:bg-stone-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-stone-900";

function ContinuePage({
  appName,
  account,
  csrfToken,
}: {
  appName: string;
  account: SignedInAccount;
  csrfToken: string;
}) {
  return (
    <section aria-labelledby="continue" className={CARD}>
      <h1 id="continue" className="text-2xl font-semibold">
        Continue to {appName} as {account.name ?? account.email}
      </h1>
      <AccountSummary account={account} />
      {/* No `action`: both forms post to this page's own URL, with the app sign-in's parameters. */}
      <form method="post" className="mt-8">
        <CsrfField token={csrfToken} />
        <button type="submit" name="intent" value="continue" className={`w-full ${PRIMARY_BUTTON}`}>
          Continue
        </button>
      </form>
      <NotYouForm csrfToken={csrfToken} />
    </section>
  );
}

function NoAccessPage({
  appName,
  homeUrl,
  account,
  csrfToken,
}: {
  appName: string;
  homeUrl: string;
  account: SignedInAccount;
  csrfToken: string;
}) {
  return (
    <section aria-labelledby="no-access" className={CARD}>
      <h1 id="no-access" className="text-2xl font-semibold">
        You don't have access to {appName}
      </h1>
      <p className="mt-2 text-stone-700">{appName} is invite-only for now, and this account isn't on its list.</p>
      <AccountSummary account={account} />
      <a href={homeUrl} className="mt-8 inline-flex items-center font-medium underline underline-offset-4">
        Back to {appName}
      </a>
      <NotYouForm csrfToken={csrfToken} />
    </section>
  );
}

function InvalidLinkPage() {
  return (
    <section aria-labelledby="invalid-link" className={CARD}>
      <h1 id="invalid-link" className="text-2xl font-semibold">
        This sign-in link isn't right
      </h1>
      <p className="mt-2 text-stone-700">
        It didn't come from an app that signs in with Questionable Focus, or it has been changed. Go back to the app and
        sign in from there.
      </p>
    </section>
  );
}

/** Signs this account out here and starts signing in again, so someone else can (POST, with CSRF, like sign-out). */
function NotYouForm({ csrfToken }: { csrfToken: string }) {
  return (
    <form method="post" className="mt-4">
      <CsrfField token={csrfToken} />
      <button
        type="submit"
        name="intent"
        value="not-you"
        className="font-medium text-stone-700 underline underline-offset-4 hover:text-stone-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-stone-900"
      >
        Not you?
      </button>
    </form>
  );
}
