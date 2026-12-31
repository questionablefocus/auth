import type { SignedInAccount } from "~/lib/sessions.server";

/** Who is signed in: their picture, name and email. */
export function AccountSummary({ account }: { account: SignedInAccount }) {
  return (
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
  );
}

/** The account's picture, or the first letter of its name when it has none. Decorative: the name is beside it. */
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
  const initial = Array.from(account.name?.trim() || account.email)[0]?.toUpperCase() ?? "";
  return (
    <span
      aria-hidden="true"
      className="flex size-16 shrink-0 items-center justify-center rounded-full bg-stone-200 text-2xl font-semibold text-stone-700"
    >
      {initial}
    </span>
  );
}
