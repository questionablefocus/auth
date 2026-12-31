/**
 * The app registry (PLAN 1.5): every app that may sign people in through this service. Code, not data: apps change
 * rarely, and a PR is the right review for a new one.
 */

/** Q1: any account may use an open app; an invite-only app allows only the accounts listed in `app_access`. */
export type AppAccess = "open" | "invite_only";

/** Where this auth service runs, from `APP_ENVIRONMENT`. Each accepts only its own kind of callback. */
export type AppEnvironment = "production" | "preview" | "development";

export interface RegisteredApp {
  /** The OAuth `client_id`, and the ID token's `aud`. */
  id: string;
  /** What the app is called on our pages ("Continue to Hiking as …"). */
  name: string;
  /** One line on the "Your apps" dashboard. */
  description: string;
  homeUrl: string;
  access: AppAccess;
  /** Where /authorize may send the person back with a code. */
  callbacks: RegisteredUrls;
  /** Where /sign-out may send the person back after signing out of all apps (`post_logout_redirect_uri`). */
  postLogoutRedirects: RegisteredUrls;
  /** The Worker secret holding the app's client secret, for /token. */
  clientSecretName: ClientSecretName;
}

/** URLs an app registers, for each environment. */
export interface RegisteredUrls {
  /** Exact `https://` URLs only. */
  production: `https://${string}`[];
  /** Whole-URL patterns pinned to the app's own preview hosts. */
  preview: RegExp[];
  /** Whole-URL patterns on localhost. */
  development: RegExp[];
}

/**
 * The Worker secrets holding apps' client secrets: the `*_CLIENT_SECRET` names `wrangler.jsonc` declares (`wrangler
 * types` writes them into `Env`), so an app can't name one the Worker config doesn't have.
 */
export type ClientSecretName = Extract<keyof Env, `${string}_CLIENT_SECRET`>;

/** Any non-zero port on localhost (no leading zeros), for an app running locally (development and tests only). */
const LOCAL_CALLBACK = /^http:\/\/localhost:[1-9]\d{0,4}\/auth\/callback$/;
const LOCAL_HOME = /^http:\/\/localhost:[1-9]\d{0,4}\/$/;

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * An app's PR previews, `https://pr-<number>-<worker>.questionable-focus.workers.dev` (as hiking's are). Pinned to the
 * whole host: `*.workers.dev` alone is shared by every Cloudflare account.
 */
function previewUrl(workerName: string, path: "/auth/callback" | "/"): RegExp {
  return new RegExp(
    `^https://pr-\\d{1,6}-${escapeRegExp(workerName)}\\.questionable-focus\\.workers\\.dev${escapeRegExp(path)}$`,
  );
}

const APPS: RegisteredApp[] = [
  {
    id: "hiking",
    name: "Hiking",
    description: "Find hiking trails and plan multi-day hikes",
    homeUrl: "https://hiking.questionablefocus.com/",
    access: "open",
    callbacks: {
      production: ["https://hiking.questionablefocus.com/auth/callback"],
      preview: [previewUrl("hiking", "/auth/callback")],
      development: [LOCAL_CALLBACK],
    },
    postLogoutRedirects: {
      production: ["https://hiking.questionablefocus.com/"],
      preview: [previewUrl("hiking", "/")],
      development: [LOCAL_HOME],
    },
    clientSecretName: "HIKING_CLIENT_SECRET",
  },
  {
    id: "dailies",
    name: "Dailies",
    description: "Daily word and number puzzles, with streaks on every device",
    homeUrl: "https://dailies.questionablefocus.com/",
    access: "open",
    callbacks: {
      production: ["https://dailies.questionablefocus.com/auth/callback"],
      preview: [previewUrl("dailies", "/auth/callback")],
      development: [LOCAL_CALLBACK],
    },
    postLogoutRedirects: {
      production: ["https://dailies.questionablefocus.com/"],
      preview: [previewUrl("dailies", "/")],
      development: [LOCAL_HOME],
    },
    clientSecretName: "DAILIES_CLIENT_SECRET",
  },
];

/** Apps the tests sign in to. Registered in development only, so no other environment knows them. */
const DEVELOPMENT_ONLY_APPS: RegisteredApp[] = [
  {
    id: "fake-app",
    name: "Fake App",
    description: "The app the tests sign in to",
    homeUrl: "http://localhost/",
    access: "open",
    callbacks: { production: [], preview: [], development: [LOCAL_CALLBACK] },
    postLogoutRedirects: { production: [], preview: [], development: [LOCAL_HOME] },
    clientSecretName: "FAKE_APP_CLIENT_SECRET",
  },
  {
    id: "fake-invite-only-app",
    name: "Fake Invite-only App",
    description: "The invite-only app the tests sign in to",
    homeUrl: "http://localhost/",
    access: "invite_only",
    callbacks: { production: [], preview: [], development: [LOCAL_CALLBACK] },
    postLogoutRedirects: { production: [], preview: [], development: [LOCAL_HOME] },
    clientSecretName: "FAKE_APP_CLIENT_SECRET",
  },
];

/** Anything but "preview" or "development" is production, so a missing or mistyped setting fails closed. */
export function appEnvironmentFrom(setting: string | undefined): AppEnvironment {
  return setting === "preview" || setting === "development" ? setting : "production";
}

/** Every app registered in this environment, in registry order. */
export function registeredApps(environment: AppEnvironment): RegisteredApp[] {
  return environment === "development" ? [...APPS, ...DEVELOPMENT_ONLY_APPS] : APPS;
}

export function findApp(clientId: string, environment: AppEnvironment): RegisteredApp | undefined {
  return registeredApps(environment).find((app) => app.id === clientId);
}

/**
 * Whether `url` is one of `registered` (an app's callbacks or post-logout redirects) in this environment: exactly, or
 * matching the whole pattern (and a URL we can redirect to, which a pattern alone doesn't promise: localhost:99999
 * isn't one).
 */
export function isRegisteredUrl(registered: RegisteredUrls, url: string, environment: AppEnvironment): boolean {
  if (!URL.canParse(url)) return false;
  if (environment === "production") return registered.production.some((exact) => exact === url);
  return registered[environment].some((pattern) => pattern.test(url));
}
