import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it } from "vitest";

import { appSignInLink } from "./support/app-sign-in";
import { pageText, TestBrowser } from "./support/browser";
import { requireRedirect } from "./support/sign-in";

/** The Worker reads `env` on every request, so changing it here changes which registry the Worker uses. */
const workerEnv: { APP_ENVIRONMENT: string } = env;
const APP_ENVIRONMENT = workerEnv.APP_ENVIRONMENT;

afterEach(() => {
  Object.assign(workerEnv, { APP_ENVIRONMENT });
});

const HIKING_PRODUCTION = "https://hiking.questionablefocus.com/auth/callback";
const HIKING_PREVIEW = "https://pr-42-hiking.questionable-focus.workers.dev/auth/callback";
const HIKING_LOCAL = "http://localhost:5173/auth/callback";

describe("which callbacks each environment accepts", () => {
  it.each([
    ["production", "an exact production callback", "hiking", HIKING_PRODUCTION],
    ["production", "dailies' production callback", "dailies", "https://dailies.questionablefocus.com/auth/callback"],
    ["preview", "an app's own PR preview", "hiking", HIKING_PREVIEW],
    ["development", "localhost", "hiking", HIKING_LOCAL],
  ])("%s accepts %s", async (environment, _, clientId, callback) => {
    Object.assign(workerEnv, { APP_ENVIRONMENT: environment });

    const response = await new TestBrowser().get(
      (await appSignInLink({ client_id: clientId, redirect_uri: callback })).url,
    );

    expect(requireRedirect(response)).toMatch(/^\/sign-in\?/);
  });

  it.each([
    ["production", "localhost", "hiking", HIKING_LOCAL],
    ["production", "a PR preview", "hiking", HIKING_PREVIEW],
    ["production", "plain http", "hiking", "http://hiking.questionablefocus.com/auth/callback"],
    ["production", "the fake app", "fake-app", "http://localhost:8788/auth/callback"],
    ["prod", "localhost (a mistyped setting is production)", "hiking", HIKING_LOCAL],
    ["preview", "localhost", "hiking", HIKING_LOCAL],
    [
      "preview",
      "another app's preview",
      "hiking",
      "https://pr-42-dailies.questionable-focus.workers.dev/auth/callback",
    ],
    [
      "preview",
      "a preview on another account",
      "hiking",
      "https://pr-42-hiking.someone-else.workers.dev/auth/callback",
    ],
    [
      "preview",
      "a lookalike host",
      "hiking",
      "https://pr-42-hiking.questionable-focus.workers.dev.attacker.example/auth/callback",
    ],
    ["preview", "the fake app", "fake-app", "http://localhost:8788/auth/callback"],
    ["development", "a production callback", "hiking", HIKING_PRODUCTION],
    ["development", "port 0", "hiking", "http://localhost:0/auth/callback"],
    ["development", "a port with a leading zero", "hiking", "http://localhost:05173/auth/callback"],
    ["development", "a port that doesn't exist", "hiking", "http://localhost:99999/auth/callback"],
  ])("%s refuses %s", async (environment, _, clientId, callback) => {
    Object.assign(workerEnv, { APP_ENVIRONMENT: environment });

    const response = await new TestBrowser().get(
      (await appSignInLink({ client_id: clientId, redirect_uri: callback })).url,
    );

    expect(response.status).toBe(400);
    expect(response.headers.get("Location")).toBeNull();
    expect(await pageText(response)).toContain("This sign-in link isn't right");
  });
});

const HIKING_HOME = "https://hiking.questionablefocus.com/";
const HIKING_PREVIEW_HOME = "https://pr-42-hiking.questionable-focus.workers.dev/";

describe("which post-logout return addresses each environment accepts", () => {
  it.each([
    ["production", "an exact production home page", "hiking", HIKING_HOME],
    ["production", "dailies' production home page", "dailies", "https://dailies.questionablefocus.com/"],
    ["preview", "an app's own PR preview", "hiking", HIKING_PREVIEW_HOME],
    ["development", "localhost", "hiking", "http://localhost:5173/"],
  ])("%s accepts %s", async (environment, _, clientId, returnTo) => {
    Object.assign(workerEnv, { APP_ENVIRONMENT: environment });

    const response = await new TestBrowser().get(signOutLink(clientId, returnTo));

    expect(requireRedirect(response)).toBe(returnTo);
  });

  it.each([
    ["production", "localhost", "hiking", "http://localhost:5173/"],
    ["production", "a PR preview", "hiking", HIKING_PREVIEW_HOME],
    ["production", "plain http", "hiking", "http://hiking.questionablefocus.com/"],
    ["production", "another page on the app", "hiking", `${HIKING_HOME}plans`],
    ["production", "another app's home page", "hiking", "https://dailies.questionablefocus.com/"],
    ["production", "the fake app", "fake-app", "http://localhost:8788/"],
    ["preview", "another app's preview", "hiking", "https://pr-42-dailies.questionable-focus.workers.dev/"],
    ["preview", "a lookalike host", "hiking", "https://pr-42-hiking.questionable-focus.workers.dev.attacker.example/"],
    ["development", "a production home page", "hiking", HIKING_HOME],
    ["development", "port 0", "hiking", "http://localhost:0/"],
    ["development", "a port with a leading zero", "hiking", "http://localhost:05173/"],
  ])("%s refuses %s", async (environment, _, clientId, returnTo) => {
    Object.assign(workerEnv, { APP_ENVIRONMENT: environment });

    const response = await new TestBrowser().get(signOutLink(clientId, returnTo));

    expect(response.status).toBe(400);
    expect(response.headers.get("Location")).toBeNull();
    expect(await pageText(response)).toContain("This sign-out link isn't right");
  });
});

/** An app's link to /sign-out, followed by someone already signed out, who goes straight back if it's registered. */
function signOutLink(clientId: string, returnTo: string): string {
  return `/sign-out?${new URLSearchParams({ client_id: clientId, post_logout_redirect_uri: returnTo })}`;
}
