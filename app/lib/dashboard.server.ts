import { env } from "cloudflare:workers";

import { appEnvironmentFrom, type RegisteredApp, registeredApps } from "~/apps";

import { appsAccountMayUse } from "./app-sign-ins.server";
import type { SignedInSession } from "./sessions.server";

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
  /** Whether the app has a live app session from this browser's auth session. */
  signedInHere: boolean;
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
export async function dashboardApps(session: SignedInSession): Promise<DashboardApps> {
  const now = new Date();
  const [apps, usage] = await Promise.all([
    appsAccountMayUse(registeredApps(appEnvironmentFrom(env.APP_ENVIRONMENT)), session.accountId),
    appUsageOf(session, now),
  ]);
  const appsById = new Map(apps.map((app) => [app.id, app]));
  const yourApps = usage.flatMap(({ appId, lastUsedAt, signedInHere }) => {
    const app = appsById.get(appId);
    if (!app) return [];
    return [{ ...toListedApp(app), lastUsedAt, lastUsedAgo: timeAgo(new Date(lastUsedAt), now), signedInHere }];
  });
  const used = new Set(yourApps.map(({ id }) => id));
  return { yourApps, moreApps: apps.filter(({ id }) => !used.has(id)).map(toListedApp) };
}

/**
 * The apps the session's account has signed in to, most recently used first, and whether each has a live app session
 * from this auth session. `last_used_at` is only empty on a row the Worker before migration 0007 wrote between that
 * migration and its own replacement's deploy.
 */
async function appUsageOf(
  { accountId, sessionId }: SignedInSession,
  now: Date,
): Promise<{ appId: string; lastUsedAt: string; signedInHere: boolean }[]> {
  const { results } = await env.CORE_DB.prepare(
    `SELECT app_id AS appId, coalesce(last_used_at, last_signed_in_at) AS lastUsedAt,
            EXISTS (SELECT 1 FROM app_sessions
                    WHERE app_sessions.session_id = ? AND app_sessions.app_id = app_usage.app_id
                      AND app_sessions.revoked_at IS NULL AND app_sessions.expires_at > ?) AS signedInHere
     FROM app_usage WHERE account_id = ? ORDER BY lastUsedAt DESC`,
  )
    .bind(sessionId, now.toISOString(), accountId)
    .all<{ appId: string; lastUsedAt: string; signedInHere: number }>();
  return results.map(({ appId, lastUsedAt, signedInHere }) => ({
    appId,
    lastUsedAt,
    signedInHere: signedInHere === 1,
  }));
}

/** Only what the page shows: never the registry's callbacks or secret names. */
function toListedApp({ id, name, description, homeUrl }: RegisteredApp): ListedApp {
  return { id, name, description, homeUrl };
}

const RELATIVE_TIME = new Intl.RelativeTimeFormat("en-GB", { numeric: "always" });

const DAY_SECONDS = 24 * 60 * 60;

/** Each unit below a year, how long it lasts, and the most of it to say before moving on to the next unit up. */
const UNITS_BELOW_A_YEAR: [Intl.RelativeTimeFormatUnit, number, number][] = [
  ["minute", 60, 59],
  ["hour", 60 * 60, 23],
  ["day", DAY_SECONDS, 29],
  ["month", 30 * DAY_SECONDS, 11],
];

/** "just now", "5 minutes ago", "1 day ago", "3 days ago", "11 months ago", "1 year ago". */
function timeAgo(then: Date, now: Date): string {
  const seconds = Math.max(0, (now.getTime() - then.getTime()) / 1000);
  if (seconds < 60) return "just now";
  for (const [unit, unitSeconds, most] of UNITS_BELOW_A_YEAR) {
    const count = Math.floor(seconds / unitSeconds);
    if (count <= most) return RELATIVE_TIME.format(-count, unit);
  }
  return RELATIVE_TIME.format(-Math.max(1, Math.floor(seconds / (365 * DAY_SECONDS))), "year");
}
