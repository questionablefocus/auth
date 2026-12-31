import { env } from "cloudflare:workers";

import { appEnvironmentFrom, type RegisteredApp, registeredApps } from "~/apps";

import { appsAccountMayUse } from "./app-sign-ins.server";

/** An app as the dashboard lists it. */
export interface ListedApp {
  id: string;
  name: string;
  description: string;
  homeUrl: string;
}

/** An app the account has signed in to, and when it last used it. */
export interface UsedApp extends ListedApp {
  /** ISO 8601. */
  lastUsedAt: string;
  /** "3 days ago", worked out on the server so the page reads the same before and after hydration. */
  lastUsedAgo: string;
}

export interface DashboardApps {
  /** Apps the account has signed in to, most recently used first. */
  yourApps: UsedApp[];
  /** The other apps the account may use, in registry order. */
  moreApps: ListedApp[];
}

/**
 * The apps on the account's dashboard, from this environment's registry: only apps the account may use (Q1), so an
 * invite-only app it has no access to never appears, even one it used before losing access.
 */
export async function dashboardApps(accountId: string): Promise<DashboardApps> {
  const now = new Date();
  const apps = await appsAccountMayUse(registeredApps(appEnvironmentFrom(env.APP_ENVIRONMENT)), accountId);
  const { results: usage } = await env.CORE_DB.prepare(
    `SELECT app_id AS appId, coalesce(last_used_at, last_signed_in_at) AS lastUsedAt FROM app_usage
     WHERE account_id = ? ORDER BY lastUsedAt DESC`,
  )
    .bind(accountId)
    .all<{ appId: string; lastUsedAt: string }>();
  const yourApps = usage.flatMap(({ appId, lastUsedAt }) => {
    const app = apps.find(({ id }) => id === appId);
    return app ? [{ ...listed(app), lastUsedAt, lastUsedAgo: timeAgo(new Date(lastUsedAt), now) }] : [];
  });
  const used = new Set(yourApps.map(({ id }) => id));
  return { yourApps, moreApps: apps.filter(({ id }) => !used.has(id)).map(listed) };
}

function listed({ id, name, description, homeUrl }: RegisteredApp): ListedApp {
  return { id, name, description, homeUrl };
}

const RELATIVE_TIME = new Intl.RelativeTimeFormat("en-GB", { numeric: "auto" });

const UNITS: [Intl.RelativeTimeFormatUnit, number][] = [
  ["year", 365 * 24 * 60 * 60],
  ["month", 30 * 24 * 60 * 60],
  ["day", 24 * 60 * 60],
  ["hour", 60 * 60],
  ["minute", 60],
];

/** "just now", "5 minutes ago", "yesterday", "3 days ago", "last month". */
function timeAgo(then: Date, now: Date): string {
  const seconds = Math.max(0, (now.getTime() - then.getTime()) / 1000);
  for (const [unit, unitSeconds] of UNITS) {
    if (seconds >= unitSeconds) return RELATIVE_TIME.format(-Math.floor(seconds / unitSeconds), unit);
  }
  return "just now";
}
