import { data, redirect } from "react-router";

import { AccountSummary } from "~/components/account-summary";
import { CsrfField } from "~/components/csrf-field";
import { continueToApp, mayContinueSilently, mayUseApp } from "~/lib/app-sign-ins.server";
import { type AuthorizeRequest, checkAuthorizeRequest, signInUrl } from "~/lib/authorize-request.server";
import { csrfTokenForForms, requireCsrfToken } from "~/lib/csrf.server";
import { requireWithinSignInRateLimit } from "~/lib/rate-limits.server";
import { type SignedInAccount, signedInSession } from "~/lib/sessions.server";
import { signOutThisBrowser } from "~/lib/workos-sign-in.server";

import type { Route } from "./+types/authorize";

export function meta(): Route.MetaDescriptors {
  return [{ title: "Continue · Questionable Focus" }];
}

/**
 * An app sends a person here to sign in (PLAN 1.2). Signed out: they sign in first, and come back. Signed in: a person
 * who has used the app before goes straight back to it with a code; otherwise, or if they've signed out of an app
 * since, they're asked "Continue to <app> as …?".
 */
export async function loader({ request }: Route.LoaderArgs) {
  const checked = await checkedAppSignIn(request);
  if (checked.refusal) return checked.refusal;
  const { appSignIn } = checked;
  const admitted = await sessionAdmittedTo(appSignIn, request);
  if (admitted.refusal) return admitted.refusal;
  const { session } = admitted;
  if (await mayContinueSilently(appSignIn.app, session)) return redirect(await continueToApp(session, appSignIn));

  const { csrfToken, headers } = csrfTokenForForms(request);
  return data({ view: "continue", appName: appSignIn.app.name, account: session.account, csrfToken } as const, {
    headers,
  });
}

/**
 * "Continue" signs the person in to the app; "Not you?" signs them out here and of every app session from this browser,
 * and starts signing in again.
 */
export async function action({ request }: Route.ActionArgs) {
  const form = await request.formData();
  await requireCsrfToken(request, form);
  const checked = await checkedAppSignIn(request);
  if (checked.refusal) return checked.refusal;
  const { appSignIn } = checked;
  const intent = form.get("intent");
  if (intent === "not-you") {
    return redirect(signInUrl(appSignIn.query), { headers: { "Set-Cookie": await signOutThisBrowser(request) } });
  }
  if (intent !== "continue") throw data("That isn't something this page does.", { status: 400 });
  const admitted = await sessionAdmittedTo(appSignIn, request);
  if (admitted.refusal) return admitted.refusal;
  return redirect(await continueToApp(admitted.session, appSignIn));
}

/**
 * The request's app sign-in, within the rate limit. A link from no registered app, or to a callback the app hasn't
 * registered, is refused on our own page (`refusal`) and never redirected anywhere. Other problems go back to the app
 * as an OAuth error.
 */
async function checkedAppSignIn(request: Request) {
  await requireWithinSignInRateLimit(request, "authorize");
  const check = checkAuthorizeRequest(new URL(request.url).searchParams);
  if (check.outcome === "error") throw redirect(check.redirectTo);
  if (check.outcome === "invalid-link") return { refusal: data({ view: "invalid-link" } as const, { status: 400 }) };
  return { appSignIn: check.request };
}

/**
 * The session that may continue to the app. Signed out, the person signs in first. An account the app doesn't allow
 * (Q1) is told so here, rather than sent to the app with its details.
 */
async function sessionAdmittedTo(appSignIn: AuthorizeRequest, request: Request) {
  const session = await signedInSession(request);
  if (!session) throw redirect(signInUrl(appSignIn.query));
  if (await mayUseApp(appSignIn.app, session.accountId)) return { session };
  const { csrfToken, headers } = csrfTokenForForms(request);
  const { name: appName, homeUrl } = appSignIn.app;
  return {
    refusal: data({ view: "no-access", appName, homeUrl, account: session.account, csrfToken } as const, {
      status: 403,
      headers,
    }),
  };
}

export default function Authorize({ loaderData, actionData }: Route.ComponentProps) {
  const page = actionData ?? loaderData;
  if (page.view === "invalid-link") return <InvalidLinkPage />;
  if (page.view === "no-access") return <NoAccessPage {...page} />;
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
