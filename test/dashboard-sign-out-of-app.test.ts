import type { User } from "@workos-inc/node";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

import { appCallback, appSignInLink, continueToApp } from "./support/app-sign-in";
import { hiddenFieldValue, pageText, TestBrowser } from "./support/browser";
import { textsOf } from "./support/html";
import { signIn } from "./support/sign-in";
import {
  FAKE_APP_SECRET,
  postRefresh,
  postToRevoke,
  postToToken,
  tokenRequestFields,
  tokensForFakeApp,
  type TokenResponse,
} from "./support/token";
import { seedWorkOSUser } from "./support/workos-emulator";

const INVITE_ONLY_APP = { id: "fake-invite-only-app", secret: FAKE_APP_SECRET };

describe("whether each app is signed in on this device", () => {
  it("says so for an app signed in from this browser, but not on another device signed in to the same account", async () => {
    const ada = await seedWorkOSUser({ email: "ada@example.com" });
    const { browser: laptop } = await tokensForFakeApp(ada);
    const phone = new TestBrowser();
    await signIn(phone, ada);

    expect(await yourApp(laptop, "Fake App")).toContain("Signed in on this device");
    expect(await yourApp(phone, "Fake App")).not.toContain("Signed in on this device");
  });

  it("stops saying so once the app signs the person out itself", async () => {
    const { tokens, browser } = await tokensForFakeApp(await seedWorkOSUser({ email: "ada@example.com" }));

    await postToRevoke({ token: tokens.refresh_token });

    expect(await yourApp(browser, "Fake App")).not.toContain("Signed in on this device");
  });
});

describe("“Sign out of <app>” on the dashboard", () => {
  it("ends only that app's sign-in from this browser: other apps and other devices still refresh", async () => {
    const ada = await seedWorkOSUser({ email: "ada@example.com" });
    const { tokens: laptopFakeApp, browser: laptop } = await tokensForFakeApp(ada);
    const laptopOtherApp = await tokensForInviteOnlyApp(laptop, ada);
    const { tokens: phoneFakeApp } = await tokensForFakeApp(ada);

    const signedOut = await signOutOfApp(laptop, "fake-app");

    expect(signedOut.status).toBe(200);
    const refused = await postRefresh(laptopFakeApp.refresh_token);
    expect(refused.status).toBe(400);
    expect(await refused.json()).toMatchObject({ error: "invalid_grant" });
    expect(await postRefresh(laptopOtherApp.refresh_token, INVITE_ONLY_APP)).toHaveProperty("status", 200);
    expect(await postRefresh(phoneFakeApp.refresh_token)).toHaveProperty("status", 200);
    const dashboard = await pageText(await laptop.get("/"));
    expect(dashboard).toContain("Your account");
    expect(dashboard).toContain("Sign out of Fake Invite-only App");
    expect(dashboard).not.toContain("Sign out of Fake App");
  });

  it("says the app will sign the person out within 15 minutes, without claiming it already has", async () => {
    const { browser } = await tokensForFakeApp(await seedWorkOSUser({ email: "ada@example.com" }));

    const text = await yourAppIn(await signOutOfApp(browser, "fake-app"), "Fake App");

    expect(text).toContain(
      "Fake App will sign you out on this device within 15 minutes, so a tab that's already open may stay signed in until then. You're still signed in here and to your other apps.",
    );
    expect(text).not.toContain("Signed in on this device");
  });

  it("makes the next sign-in to that app from this browser ask “Continue as … / Not you?”, but not other apps'", async () => {
    const ada = await seedWorkOSUser({ email: "ada@example.com", firstName: "Ada" });
    const { browser } = await tokensForFakeApp(ada);
    await tokensForInviteOnlyApp(browser, ada);
    await signOutOfApp(browser, "fake-app");

    const otherApp = await browser.get((await appSignInLink({ client_id: INVITE_ONLY_APP.id })).url);
    const fakeApp = await browser.get((await appSignInLink()).url);

    expect(appCallback(otherApp).parameters.get("code")).toEqual(expect.any(String));
    expect(fakeApp.status).toBe(200);
    const text = await pageText(fakeApp);
    expect(text).toContain("Continue to Fake App as Ada");
    expect(text).toContain("Not you?");
  });

  it("goes back to silent sign-ins once the person continues to that app", async () => {
    const { browser } = await tokensForFakeApp(await seedWorkOSUser({ email: "ada@example.com" }));
    await signOutOfApp(browser, "fake-app");

    await continueToApp(browser, (await appSignInLink()).url);
    const next = await browser.get((await appSignInLink()).url);

    expect(appCallback(next).parameters.get("code")).toEqual(expect.any(String));
  });

  it.each([
    ["without the form's CSRF token", () => ({ app: "fake-app" }), {}],
    ["with the wrong CSRF token", () => ({ app: "fake-app", csrf: "x".repeat(43) }), {}],
    ["from another site", (csrf: string) => ({ app: "fake-app", csrf }), { "Sec-Fetch-Site": "cross-site" }],
  ])("refuses a sign-out %s, and the app stays signed in", async (_, fields, headers) => {
    const { tokens, browser } = await tokensForFakeApp(await seedWorkOSUser({ email: "ada@example.com" }));
    const csrf = await hiddenFieldValue(await browser.get("/"), "csrf");

    const refused = await browser.post("/?index", fields(csrf), headers);

    expect(refused.status).toBe(403);
    expect(await postRefresh(tokens.refresh_token)).toHaveProperty("status", 200);
  });

  it("refuses an app that isn't registered here", async () => {
    const { browser } = await tokensForFakeApp(await seedWorkOSUser({ email: "ada@example.com" }));

    expect((await signOutOfApp(browser, "not-an-app")).status).toBe(400);
  });
});

/** Presses "Sign out of <app>" on the dashboard (or posts it for any app ID). */
async function signOutOfApp(browser: TestBrowser, appId: string): Promise<Response> {
  const csrf = await hiddenFieldValue(await browser.get("/"), "csrf");
  return browser.post("/?index", { csrf, app: appId });
}

/** The text of the app's entry under "Your apps" on the dashboard. */
async function yourApp(browser: TestBrowser, name: string): Promise<string> {
  return yourAppIn(await browser.get("/"), name);
}

async function yourAppIn(dashboard: Response, name: string): Promise<string> {
  const entries = await textsOf(await dashboard.text(), 'section[aria-labelledby="your-apps"] li');
  const entry = entries.find((text) => text.startsWith(`${name} `));
  if (!entry) throw new Error(`${name} isn't under “Your apps”`);
  return entry;
}

/** Gives the account access to the invite-only app, and signs in to it from `browser`, as far as its tokens. */
async function tokensForInviteOnlyApp(browser: TestBrowser, user: User): Promise<TokenResponse> {
  await env.CORE_DB.prepare(
    `INSERT OR IGNORE INTO app_access (app_id, account_id, granted_at)
     SELECT ?, id, ? FROM accounts WHERE workos_user_id = ?`,
  )
    .bind(INVITE_ONLY_APP.id, new Date().toISOString(), user.id)
    .run();
  const link = await appSignInLink({ client_id: INVITE_ONLY_APP.id });
  const code = appCallback(await continueToApp(browser, link.url)).parameters.get("code") ?? "";
  const response = await postToToken(tokenRequestFields(code, link), INVITE_ONLY_APP);
  if (response.status !== 200) throw new Error(`/token answered ${response.status}`);
  return response.json<TokenResponse>();
}
