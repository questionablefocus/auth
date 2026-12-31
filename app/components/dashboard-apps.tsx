import type { DashboardApps, ListedApp, UsedApp } from "~/lib/dashboard.server";

import { CARD } from "./card";

/**
 * "Your apps" (apps the account has signed in to, most recently used first) and, below it, "More from Questionable
 * Focus". Someone who hasn't signed in to any app yet sees only the second.
 */
export function DashboardAppLists({ yourApps, moreApps }: DashboardApps) {
  return (
    <>
      {yourApps.length > 0 && (
        <AppList id="your-apps" heading="Your apps">
          {yourApps.map((app) => (
            <AppListItem key={app.id} app={app}>
              <LastUsed app={app} />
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

function LastUsed({ app }: { app: UsedApp }) {
  return (
    <p className="mt-1 text-sm text-stone-600">
      Last used <time dateTime={app.lastUsedAt}>{app.lastUsedAgo}</time>
    </p>
  );
}
