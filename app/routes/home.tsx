import { data, Link } from "react-router";

import { AccountSummary } from "~/components/account-summary";
import { CsrfField } from "~/components/csrf-field";
import { csrfTokenForForms } from "~/lib/csrf.server";
import { type SignedInAccount, signedInAccount } from "~/lib/sessions.server";

import type { Route } from "./+types/home";

export function meta(): Route.MetaDescriptors {
  return [
    { title: "Questionable Focus account" },
    { name: "description", content: "One account for every Questionable Focus app." },
  ];
}

export async function loader({ request }: Route.LoaderArgs) {
  const account = await signedInAccount(request);
  if (!account) return { signedIn: null };
  const { csrfToken, headers } = csrfTokenForForms(request);
  return data({ signedIn: { account, csrfToken } }, { headers });
}

export default function Home({ loaderData: { signedIn } }: Route.ComponentProps) {
  return signedIn ? <AccountPage {...signedIn} /> : <SignedOutPage />;
}

function AccountPage({ account, csrfToken }: { account: SignedInAccount; csrfToken: string }) {
  return (
    <section aria-labelledby="account" className="rounded-2xl border border-stone-200 bg-white p-6 shadow-sm">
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
    <section aria-labelledby="signed-out" className="rounded-2xl border border-stone-200 bg-white p-6 shadow-sm">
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
