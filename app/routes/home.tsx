import { data, Link } from "react-router";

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
  if (!account) return { account: null, csrfToken: null };
  const { csrfToken, headers } = csrfTokenForForms(request);
  return data({ account, csrfToken }, { headers });
}

export default function Home({ loaderData: { account, csrfToken } }: Route.ComponentProps) {
  return account && csrfToken ? <AccountPage account={account} csrfToken={csrfToken} /> : <SignedOutPage />;
}

function AccountPage({ account, csrfToken }: { account: SignedInAccount; csrfToken: string }) {
  return (
    <section aria-labelledby="account" className="rounded-2xl border border-stone-200 bg-white p-6 shadow-sm">
      <h1 id="account" className="text-2xl font-semibold">
        Your account
      </h1>
      <div className="mt-6 flex items-center gap-4">
        <AccountPicture account={account} />
        <dl className="min-w-0">
          {account.name && (
            <>
              <dt className="sr-only">Name</dt>
              <dd className="truncate text-lg font-medium">{account.name}</dd>
            </>
          )}
          <dt className="sr-only">Email</dt>
          <dd className="truncate text-stone-700">{account.email}</dd>
        </dl>
      </div>
      <form method="post" action="/sign-out" className="mt-8">
        <CsrfField token={csrfToken} />
        <button
          type="submit"
          className="h-11 rounded-lg border border-stone-300 bg-white px-5 font-medium hover:bg-stone-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-stone-900"
        >
          Sign out
        </button>
      </form>
    </section>
  );
}

function AccountPicture({ account }: { account: SignedInAccount }) {
  if (account.pictureUrl) {
    return (
      <img
        src={account.pictureUrl}
        alt=""
        referrerPolicy="no-referrer"
        className="size-16 shrink-0 rounded-full bg-stone-200 object-cover"
      />
    );
  }
  const initial = (account.name ?? account.email).charAt(0).toUpperCase();
  return (
    <span
      aria-hidden="true"
      className="flex size-16 shrink-0 items-center justify-center rounded-full bg-stone-200 text-2xl font-semibold text-stone-700"
    >
      {initial}
    </span>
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
