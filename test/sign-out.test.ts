import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

import { appCallback, appSignInLink, press } from "./support/app-sign-in";
import { hiddenFieldValue, pageText, TEST_ORIGIN, TestBrowser } from "./support/browser";
import { attributesOf } from "./support/html";
import { isSignedIn, requireRedirect, signOut } from "./support/sign-in";
import { postRefresh, postToRevoke, tokensForFakeApp } from "./support/token";
import { seedWorkOSUser } from "./support/workos-emulator";

const FAKE_APP_HOME = "http://localhost:8788/";

describe("after the person signs out of an app", () => {
  it("their next sign-in to an app they've used asks “Continue as … / Not you?” instead of going straight back", async () => {
    const { tokens, browser } = await tokensForFakeApp(
      await seedWorkOSUser({ email: "ada@example.com", firstName: "Ada" }),
    );

    await postToRevoke({ token: tokens.refresh_token });
    const link = await appSignInLink();
    const page = await browser.get(link.url);

    expect(page.status).toBe(200);
    const text = await pageText(page);
    expect(text).toContain("Continue to Fake App as Ada");
    expect(text).toContain("Not you?");
  });

  it("pressing Continue signs them in, and the sign-in after that is silent again", async () => {
    const { tokens, browser } = await tokensForFakeApp(await seedWorkOSUser({ email: "ada@example.com" }));
    await postToRevoke({ token: tokens.refresh_token });

    const continued = await press(browser, (await appSignInLink()).url, "continue");
    const next = await browser.get((await appSignInLink()).url);

    expect(appCallback(continued).parameters.get("code")).toEqual(expect.any(String));
    expect(appCallback(next).parameters.get("code")).toEqual(expect.any(String));
  });

  it("“Not you?” signs them out here and of every app, and starts signing in again for the same app", async () => {
    const { tokens, browser } = await tokensForFakeApp(await seedWorkOSUser({ email: "ada@example.com" }));
    const link = await appSignInLink();

    const notYou = await browser.post(link.url, {
      csrf: await hiddenFieldValue(await browser.get("/"), "csrf"),
      intent: "not-you",
    });

    expect(requireRedirect(notYou)).toBe(`/sign-in?${new URL(link.url, TEST_ORIGIN).searchParams}`);
    expect(await isSignedIn(browser)).toBe(false);
    expect((await postRefresh(tokens.refresh_token)).status).toBe(400);
  });
});

describe("signing out of all apps", () => {
  it("from the account page ends the auth session and every app session from it", async () => {
    const { tokens, browser } = await tokensForFakeApp(await seedWorkOSUser({ email: "ada@example.com" }));

    const signedOut = await signOut(browser);

    expect(requireRedirect(signedOut)).toBe("/");
    expect(await isSignedIn(browser)).toBe(false);
    // Revoked with the auth session, not only refused at the app's next refresh.
    const appSession = await env.CORE_DB.prepare("SELECT revoked_at AS revokedAt FROM app_sessions WHERE id = ?")
      .bind(tokens.refresh_token.split(".")[0])
      .first<{ revokedAt: string | null }>();
    expect(appSession?.revokedAt).toEqual(expect.any(String));
    expect((await postRefresh(tokens.refresh_token)).status).toBe(400);
  });

  it("from an app's link asks first, then goes back to the app's registered page with its state", async () => {
    const { tokens, browser } = await tokensForFakeApp(await seedWorkOSUser({ email: "ada@example.com" }));
    const url = signOutUrl({ client_id: "fake-app", post_logout_redirect_uri: FAKE_APP_HOME, state: "abc" });

    const confirm = await browser.get(url);
    const links = await attributesOf(await confirm.clone().text(), "main a", "href");
    const signedOut = await browser.post(url, { csrf: await hiddenFieldValue(confirm.clone(), "csrf") });

    expect(confirm.status).toBe(200);
    // "Stay signed in" goes back without the app's state, which would say signing out happened.
    expect(links).toEqual([FAKE_APP_HOME]);
    expect(await pageText(confirm)).toContain("Sign out of all Questionable Focus apps?");
    expect(requireRedirect(signedOut)).toBe(`${FAKE_APP_HOME}?state=abc`);

    expect((await postRefresh(tokens.refresh_token)).status).toBe(400);
  });

  it("only asks when visited, so a link or image from another site can't sign anyone out", async () => {
    const { tokens, browser } = await tokensForFakeApp(await seedWorkOSUser({ email: "ada@example.com" }));

    const visits = [await browser.get("/sign-out"), await browser.get(signOutUrl({ client_id: "fake-app" }))];

    expect(visits.map((visit) => visit.status)).toEqual([200, 200]);
    expect(await isSignedIn(browser)).toBe(true);
    expect((await postRefresh(tokens.refresh_token)).status).toBe(200);
  });

  it("sends someone already signed out straight back to the app", async () => {
    const response = await new TestBrowser().get(
      signOutUrl({ client_id: "fake-app", post_logout_redirect_uri: FAKE_APP_HOME }),
    );

    expect(requireRedirect(response)).toBe(FAKE_APP_HOME);
  });

  it.each([
    [
      "a return address on another site",
      { client_id: "fake-app", post_logout_redirect_uri: "https://attacker.example/" },
    ],
    [
      "a return address the app didn't register",
      { client_id: "fake-app", post_logout_redirect_uri: `${FAKE_APP_HOME}x` },
    ],
    ["a return address and no app", { post_logout_redirect_uri: FAKE_APP_HOME }],
    ["an unknown app", { client_id: "not-an-app", post_logout_redirect_uri: FAKE_APP_HOME }],
  ])("shows a page instead of redirecting, and doesn't sign out, for %s", async (_, parameters) => {
    const { tokens, browser } = await tokensForFakeApp(await seedWorkOSUser({ email: "ada@example.com" }));
    const url = signOutUrl(parameters);

    const page = await browser.get(url);
    const posted = await browser.post(url, { csrf: await hiddenFieldValue(await browser.get("/"), "csrf") });

    for (const response of [page, posted]) {
      expect(response.status).toBe(400);
      expect(response.headers.get("Location")).toBeNull();
    }
    expect(await pageText(page)).toContain("This sign-out link isn't right");
    expect(await isSignedIn(browser)).toBe(true);
    expect((await postRefresh(tokens.refresh_token)).status).toBe(200);
  });

  it("without a return address, asks first and then stays here, even when it names the app", async () => {
    const { browser } = await tokensForFakeApp(await seedWorkOSUser({ email: "ada@example.com" }));
    const url = signOutUrl({ client_id: "fake-app" });

    const confirm = await browser.get(url);
    const text = await pageText(confirm.clone());
    const signedOut = await browser.post(url, { csrf: await hiddenFieldValue(confirm, "csrf") });

    expect(text).toContain("Stay signed in");
    expect(text).not.toContain("go back to Fake App");
    expect(requireRedirect(signedOut)).toBe("/");
  });

  it.each([
    ["an empty state", ""],
    ["a state over 512 characters", "s".repeat(513)],
  ])("refuses %s", async (_, state) => {
    const url = signOutUrl({ client_id: "fake-app", post_logout_redirect_uri: FAKE_APP_HOME, state });

    expect((await new TestBrowser().get(url)).status).toBe(400);
  });

  it("refuses a parameter sent twice", async () => {
    const url = `${signOutUrl({ client_id: "fake-app", post_logout_redirect_uri: FAKE_APP_HOME })}&post_logout_redirect_uri=x`;

    expect((await new TestBrowser().get(url)).status).toBe(400);
  });
});

describe("every POST", () => {
  it.each([
    ["/sign-out", () => "/sign-out"],
    ["/sign-out from an app", () => signOutUrl({ client_id: "fake-app", post_logout_redirect_uri: FAKE_APP_HOME })],
    ["/authorize's Continue", async () => (await appSignInLink()).url],
  ])("refuses %s without this browser's CSRF token, or from another site", async (_, urlOf) => {
    const { tokens, browser } = await tokensForFakeApp(await seedWorkOSUser({ email: "ada@example.com" }));
    const url = await urlOf();
    const csrf = await hiddenFieldValue(await browser.get("/"), "csrf");

    const withoutToken = await browser.post(url, { intent: "continue" });
    const crossSite = await browser.post(url, { csrf, intent: "continue" }, { "Sec-Fetch-Site": "cross-site" });

    expect([withoutToken.status, crossSite.status]).toEqual([403, 403]);
    expect((await postRefresh(tokens.refresh_token)).status).toBe(200);
  });
});

describe("OpenID discovery", () => {
  it("names /sign-out as the end-session endpoint", async () => {
    const discovery = await exports.default.fetch(`${TEST_ORIGIN}/.well-known/openid-configuration`);

    expect(await discovery.json()).toMatchObject({ end_session_endpoint: `${TEST_ORIGIN}/sign-out` });
  });
});

function signOutUrl(parameters: Record<string, string>): string {
  return `/sign-out?${new URLSearchParams(parameters)}`;
}
