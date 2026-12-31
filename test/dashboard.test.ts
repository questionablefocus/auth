import type { User } from "@workos-inc/node";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";

import { appSignInLink, continueToApp } from "./support/app-sign-in";
import { pageText, TestBrowser } from "./support/browser";
import { attributesOf, textsOf } from "./support/html";
import { signIn } from "./support/sign-in";
import { postRefresh, tokensForFakeApp, type TokenResponse } from "./support/token";
import { seedWorkOSUser } from "./support/workos-emulator";

/** The Worker reads `env` on every request, so changing it here changes which registry the Worker uses. */
const workerEnv: { APP_ENVIRONMENT: string } = env;
const APP_ENVIRONMENT = workerEnv.APP_ENVIRONMENT;

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

afterEach(() => {
  vi.useRealTimers();
  Object.assign(workerEnv, { APP_ENVIRONMENT });
});

describe("the “Your apps” dashboard", () => {
  it("shows someone who hasn't used an app yet only “More from Questionable Focus”, with what each app is and a link to it", async () => {
    const browser = await signedInHere(await seedWorkOSUser({ email: "ada@example.com" }));

    const dashboard = await browser.get("/");
    const html = await dashboard.text();

    expect(dashboard.headers.get("Cache-Control")).toBe("no-store");
    expect(await appsListed(html, "your-apps")).toEqual([]);
    expect(await appsListed(html, "more-apps")).toEqual(["Hiking", "Dailies", "Fake App"]);
    expect(await attributesOf(html, 'section[aria-labelledby="more-apps"] h3 a', "href")).toEqual([
      "https://hiking.questionablefocus.com/",
      "https://dailies.questionablefocus.com/",
      "http://localhost/",
    ]);
    expect(await textsOf(html, 'section[aria-labelledby="more-apps"] li p')).toEqual([
      "Find hiking trails and plan multi-day hikes",
      "Daily word and number puzzles, with streaks on every device",
      "The app the tests sign in to",
    ]);
  });

  it("lists the apps the account has signed in to, most recently used first, above the others", async () => {
    const { browser } = await tokensForFakeApp(await seedWorkOSUser({ email: "ada@example.com" }));
    const start = Date.now();
    vi.useFakeTimers({ toFake: ["Date"], now: start + HOUR });
    await signInToHiking(browser);

    const html = await (await browser.get("/")).text();

    expect(await appsListed(html, "your-apps")).toEqual(["Hiking", "Fake App"]);
    expect(await appsListed(html, "more-apps")).toEqual(["Dailies"]);
  });

  it("counts an app refreshing its sign-in as using it", async () => {
    const { tokens, browser } = await tokensForFakeApp(await seedWorkOSUser({ email: "ada@example.com" }));
    const start = Date.now();
    vi.useFakeTimers({ toFake: ["Date"], now: start + HOUR });
    await signInToHiking(browser);
    vi.setSystemTime(start + 2 * HOUR);

    await refreshed(tokens);

    expect(await appsListed(await (await browser.get("/")).text(), "your-apps")).toEqual(["Fake App", "Hiking"]);
  });

  it("says when each app was last used", async () => {
    const { tokens, browser } = await tokensForFakeApp(await seedWorkOSUser({ email: "ada@example.com" }));
    const justSignedIn = await yourAppsText(browser);
    const start = Date.now();
    vi.useFakeTimers({ toFake: ["Date"], now: start + 3 * DAY });
    const threeDaysLater = await yourAppsText(browser);
    await refreshed(tokens);
    vi.setSystemTime(start + 3 * DAY + 20 * 60 * 1000);

    expect(justSignedIn).toContain("Fake App The app the tests sign in to Last used just now");
    expect(threeDaysLater).toContain("Fake App The app the tests sign in to Last used 3 days ago");
    expect(await yourAppsText(browser)).toContain("Last used 20 minutes ago");
    vi.setSystemTime(start + 3 * DAY + 362 * DAY);
    expect(await yourAppsText(browser)).toContain("Last used 1 year ago");
  });

  it("never lists an invite-only app the account has no access to", async () => {
    const browser = await signedInHere(await seedWorkOSUser({ email: "ada@example.com" }));

    expect(await pageText(await browser.get("/"))).not.toContain("Fake Invite-only App");
  });

  it("lists an invite-only app once the account has access, and drops it again when the access is withdrawn", async () => {
    const ada = await seedWorkOSUser({ email: "ada@example.com" });
    const browser = await signedInHere(ada);
    await grantInviteOnlyApp(ada);
    const withAccess = await (await browser.get("/")).text();
    await continueToApp(browser, (await appSignInLink({ client_id: "fake-invite-only-app" })).url);
    const used = await (await browser.get("/")).text();

    await withdrawInviteOnlyApp(ada);

    expect(await appsListed(withAccess, "more-apps")).toContain("Fake Invite-only App");
    expect(await appsListed(used, "your-apps")).toEqual(["Fake Invite-only App"]);
    expect(await pageText(await browser.get("/"))).not.toContain("Fake Invite-only App");
  });

  it("never shows another account's apps", async () => {
    await tokensForFakeApp(await seedWorkOSUser({ email: "ada@example.com" }));
    const grace = await signedInHere(await seedWorkOSUser({ email: "grace@example.com" }));

    const html = await (await grace.get("/")).text();

    expect(await appsListed(html, "your-apps")).toEqual([]);
    expect(await appsListed(html, "more-apps")).toContain("Fake App");
  });

  it("lists only the apps registered in the environment it runs in, so production never shows the test apps", async () => {
    const browser = await signedInHere(await seedWorkOSUser({ email: "ada@example.com" }));
    Object.assign(workerEnv, { APP_ENVIRONMENT: "production" });

    const html = await (await browser.get("/")).text();

    expect(await appsListed(html, "more-apps")).toEqual(["Hiking", "Dailies"]);
  });
});

async function signedInHere(user: User): Promise<TestBrowser> {
  const browser = new TestBrowser();
  await signIn(browser, user);
  return browser;
}

/** Signs in to hiking as far as its callback: development accepts its localhost callback. */
async function signInToHiking(browser: TestBrowser): Promise<void> {
  await continueToApp(browser, (await appSignInLink({ client_id: "hiking" })).url);
}

async function refreshed(tokens: TokenResponse): Promise<void> {
  const response = await postRefresh(tokens.refresh_token);
  if (response.status !== 200) throw new Error(`The refresh was refused (${response.status})`);
}

/** The names of the apps in one of the dashboard's lists, in order. */
async function appsListed(html: string, list: "your-apps" | "more-apps"): Promise<string[]> {
  return textsOf(html, `section[aria-labelledby="${list}"] h3`);
}

async function yourAppsText(browser: TestBrowser): Promise<string> {
  return (await textsOf(await (await browser.get("/")).text(), 'section[aria-labelledby="your-apps"]')).join(" ");
}

async function grantInviteOnlyApp(user: User): Promise<void> {
  await env.CORE_DB.prepare(
    `INSERT INTO app_access (app_id, account_id, granted_at)
     SELECT 'fake-invite-only-app', id, ? FROM accounts WHERE workos_user_id = ?`,
  )
    .bind(new Date().toISOString(), user.id)
    .run();
}

async function withdrawInviteOnlyApp(user: User): Promise<void> {
  await env.CORE_DB.prepare(
    `DELETE FROM app_access
     WHERE app_id = 'fake-invite-only-app' AND account_id = (SELECT id FROM accounts WHERE workos_user_id = ?)`,
  )
    .bind(user.id)
    .run();
}
