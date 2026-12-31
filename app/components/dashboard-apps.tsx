import type { DashboardApps, ListedApp, UsedApp } from "~/lib/dashboard.server";

import { CARD, SECONDARY_BUTTON } from "./card";
import { CsrfField } from "./csrf-field";

/**
 * "Your apps" (apps the account has signed in to, most recently used first, each with whether it's signed in on this
 * device and a way to sign out of it) and, below it, "More from Questionable Focus". Someone who hasn't signed in to
 * any app yet sees only the second.
 */
export function DashboardAppLists({
  apps: { yourApps, moreApps },
  csrfToken,
}: {
  apps: DashboardApps;
  csrfToken: string;
}) {
  return (
    <>
      {yourApps.length > 0 && (
        <AppList id="your-apps" heading="Your apps">
          {yourApps.map((app) => (
            <AppListItem key={app.id} app={app}>
              <LastUsed app={app} />
              <OnThisDevice app={app} csrfToken={csrfToken} />
            </AppListItem>
          ))}
        </AppList>
      )}
      {moreApps.length > 0 && (
        <AppList id="more-apps" heading="More from Questionable Focus">
          {moreApps.map((app) => (
            <AppListItem key={app.id} app={app} />
          ))}
        </AppList>
      )}
    </>
  );
}

function AppList({ id, heading, children }: { id: string; heading: string; children: React.ReactNode }) {
  return (
    <section aria-labelledby={id} className={`mt-6 ${CARD}`}>
      <h2 id={id} className="text-xl font-semibold">
        {heading}
      </h2>
      <ul className="mt-2 divide-y divide-stone-200">{children}</ul>
    </section>
  );
}

function AppListItem({ app, children }: { app: ListedApp; children?: React.ReactNode }) {
  return (
    <li className="py-4 last:pb-0">
      <h3 className="text-lg font-medium">
        <a
          href={app.homeUrl}
          className="underline underline-offset-4 hover:text-stone-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-stone-900"
        >
          {app.name}
        </a>
      </h3>
      <p className="text-stone-700">{app.description}</p>
      {children}
    </li>
  );
}

function OnThisDevice({ app, csrfToken }: { app: UsedApp; csrfToken: string }) {
  if (app.onThisDevice === "signed-in") return <SignedInHere app={app} csrfToken={csrfToken} />;
  if (app.onThisDevice === "signing-out") return <SigningOutNote app={app} />;
  return null;
}

/** "Signed in on this device", and "Sign out of <app>", which posts to the dashboard (`/`). */
function SignedInHere({ app, csrfToken }: { app: UsedApp; csrfToken: string }) {
  return (
    <form method="post" action="/?index" className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2">
      <CsrfField token={csrfToken} />
      <input type="hidden" name="app" value={app.id} />
      <p className="text-sm font-medium text-emerald-800">Signed in on this device</p>
      <button type="submit" className={`h-10 px-4 text-sm ${SECONDARY_BUTTON}`}>
        Sign out of {app.name}
      </button>
    </form>
  );
}

/**
 * For 15 minutes after "Sign out of <app>": honest that the app only finds out at its next check (PLAN 1.2), so it
 * doesn't promise the app is signed out already.
 */
function SigningOutNote({ app }: { app: UsedApp }) {
  return (
    <output className="mt-3 block rounded-lg bg-stone-100 px-3 py-2 text-sm text-stone-700">
      {app.name} will sign you out on this device within 15 minutes, so a tab that's already open may stay signed in
      until then. You're still signed in here and to your other apps.
    </output>
  );
}

function LastUsed({ app }: { app: UsedApp }) {
  return (
    <p className="mt-1 text-sm text-stone-600">
      Last used <time dateTime={app.lastUsedAt}>{app.lastUsedAgo}</time>
    </p>
  );
}
