import type { User } from "@workos-inc/node";
import { describe, expect, it } from "vitest";

import { grantInviteOnlyAccess } from "./support/app-access";
import {
  appCallback,
  appSignInLink,
  FAKE_APP,
  INVITE_ONLY_APP,
  press,
  signInFromApp,
  signInOnPage,
} from "./support/app-sign-in";
import { hiddenFieldValue, pageText, TestBrowser } from "./support/browser";
import { leaveBrowserAtCheckEmail } from "./support/email-verification";
import { attributesOf, textsOf } from "./support/html";
import { waitForTimeInThisRateLimitMinute } from "./support/rate-limits";
import { isSignedIn, pressContinueWith, requireRedirect, signIn } from "./support/sign-in";
import { seedWorkOSUser } from "./support/workos-emulator";

describe("an app's sign-in link", () => {
  it.each([
    ["names no app", { client_id: null }],
    ["names an app that isn't registered", { client_id: "not-an-app" }],
    ["has no callback", { redirect_uri: null }],
    ["has a callback on another site", { redirect_uri: "https://attacker.example/auth/callback" }],
    ["has a callback the app didn't register", { redirect_uri: "http://localhost:8788/somewhere-else" }],
    [
      "has a registered callback with more added",
      { redirect_uri: `${FAKE_APP.callback}?next=https://attacker.example` },
    ],
  ])("is refused on our own page, never redirected, when it %s", async (_, parameters) => {
    const response = await new TestBrowser().get((await appSignInLink(parameters)).url);

    await expectRefusedOnOurOwnPage(response);
  });

  it("is refused on our own page when it repeats a parameter, since we can't tell which was meant", async () => {
    const { url } = await appSignInLink();

    const response = await new TestBrowser().get(
      `${url}&redirect_uri=${encodeURIComponent("https://attacker.example")}`,
    );

    await expectRefusedOnOurOwnPage(response);
  });

  it.each([
    ["asks for something other than a code", { response_type: "token" }, "unsupported_response_type"],
    ["leaves out response_type", { response_type: null }, "invalid_request"],
    ["asks for an unsupported response_mode", { response_mode: "fragment" }, "invalid_request"],
    ["sends an unsupported prompt", { prompt: "none" }, "invalid_request"],
    ["sends a request object", { request: "eyJhbGciOiJub25lIn0.." }, "request_not_supported"],
    ["sends a request_uri", { request_uri: "https://example.com/req.jwt" }, "request_uri_not_supported"],
    ["has no PKCE challenge", { code_challenge: null }, "invalid_request"],
    ["uses plain PKCE", { code_challenge_method: "plain" }, "invalid_request"],
    ["asks for scopes we don't offer", { scope: "openid admin" }, "invalid_scope"],
    ["asks for scopes without openid", { scope: "email" }, "invalid_scope"],
  ])("goes back to the app with an OAuth error and its state when it %s", async (_, parameters, error) => {
    const link = await appSignInLink(parameters);

    const { callback, parameters: returned } = appCallback(await new TestBrowser().get(link.url));

    expect(callback).toBe(FAKE_APP.callback);
    expect(returned.get("error")).toBe(error);
    expect(returned.get("state")).toBe(link.state);
    expect(returned.has("code")).toBe(false);
  });

  it("accepts response_mode=query", async () => {
    const link = await appSignInLink({ response_mode: "query" });

    const response = await new TestBrowser().get(link.url);
    const location = requireRedirect(response);

    expect(location).toMatch(/^\/sign-in\?/);
    expect(new URL(location, "https://auth.test").searchParams.get("response_mode")).toBe("query");
  });

  it("goes back to the app with an OAuth error, and no state, when it has no state", async () => {
    const { callback, parameters } = appCallback(
      await new TestBrowser().get((await appSignInLink({ state: null })).url),
    );

    expect(callback).toBe(FAKE_APP.callback);
    expect(parameters.get("error")).toBe("invalid_request");
    expect(parameters.has("state")).toBe(false);
  });
});

describe("signing in to an app", () => {
  it("sends a signed-out person to sign in, asks them to continue, and returns them to the app with a code", async () => {
    const ada = await seedWorkOSUser({ email: "ada@example.com", firstName: "Ada", lastName: "Lovelace" });
    const browser = new TestBrowser();
    const link = await appSignInLink();
    const signInPage = await pageText(await browser.get(requireRedirect(await browser.get(link.url))));

    const resumed = requireRedirect(await signInFromApp(browser, link, ada));
    const continuePage = await pageText(await browser.get(resumed));
    const { callback, parameters } = appCallback(await press(browser, resumed, "continue"));

    expect(signInPage).toContain("Sign in to continue to Fake App");
    expect(resumed).toBe(link.url);
    expect(continuePage).toContain("Continue to Fake App as Ada Lovelace");
    expect(continuePage).toContain(ada.email);
    expect(continuePage).toContain("Not you?");
    expect(callback).toBe(FAKE_APP.callback);
    expect(parameters.get("state")).toBe(link.state);
    expect(parameters.get("code")).toEqual(expect.any(String));
  });

  it("returns a person straight to the app, with a new code, once they've used it", async () => {
    const browser = await browserSignedInToFakeApp(await seedWorkOSUser({ email: "ada@example.com" }));
    const link = await appSignInLink();

    const { callback, parameters } = appCallback(await browser.get(link.url));

    expect(callback).toBe(FAKE_APP.callback);
    expect(parameters.get("state")).toBe(link.state);
    expect(parameters.get("code")).toEqual(expect.any(String));
  });

  it("asks a person signed in here to continue the first time they use an app", async () => {
    const browser = new TestBrowser();
    await signIn(browser, await seedWorkOSUser({ email: "ada@example.com", firstName: "Ada" }));

    const page = await browser.get((await appSignInLink()).url);

    expect(page.status).toBe(200);
    expect(await pageText(page)).toContain("Continue to Fake App as Ada");
  });

  it("resumes the app sign-in after a sign-in that needed an emailed code", async () => {
    const browser = new TestBrowser();
    const link = await appSignInLink();
    const { user, code } = await leaveBrowserAtCheckEmail(browser, "microsoft", link.url);

    const csrf = await hiddenFieldValue(await browser.get("/check-email"), "csrf");
    const resumed = requireRedirect(await browser.post("/check-email", { csrf, code }));

    expect(resumed).toBe(link.url);
    expect(await pageText(await browser.get(resumed))).toContain(`Continue to Fake App as ${user.firstName}`);
  });

  it('signs a person out and starts signing in again for the same app with "Not you?"', async () => {
    const ada = await seedWorkOSUser({ email: "ada@example.com", firstName: "Ada" });
    const grace = await seedWorkOSUser({ email: "grace@example.com", firstName: "Grace" });
    const browser = new TestBrowser();
    await signIn(browser, ada);
    const adasBrowserCopy = browser.clone();
    const link = await appSignInLink();

    const signInPath = requireRedirect(await press(browser, link.url, "not-you"));
    const resumed = requireRedirect(await signInOnPage(browser, signInPath, grace));

    expect(signInPath).toBe(link.url.replace("/authorize", "/sign-in"));
    expect(await isSignedIn(adasBrowserCopy)).toBe(false);
    expect(await pageText(await browser.get(resumed))).toContain("Continue to Fake App as Grace");
  });

  it('keeps the app sign-in when the person cancels at the provider, so "Try again" carries on with it', async () => {
    const browser = new TestBrowser();
    const signInPath = requireRedirect(await browser.get((await appSignInLink()).url));
    const toWorkOS = new URL(requireRedirect(await pressContinueWith(browser, "google", signInPath)));

    const cancelled = await browser.get(
      `/callback/workos?error=access_denied&state=${toWorkOS.searchParams.get("state")}`,
    );

    expect(cancelled.status).toBe(400);
    expect(await linkTarget(await cancelled.text(), "Try again")).toBe(signInPath);
  });

  it("sends a signed-in person from the app's sign-in page back to /authorize", async () => {
    const browser = new TestBrowser();
    await signIn(browser, await seedWorkOSUser({ email: "ada@example.com" }));
    const link = await appSignInLink();

    expect(requireRedirect(await browser.get(link.url.replace("/authorize", "/sign-in")))).toBe(link.url);
  });

  it("refuses Continue without this browser's CSRF token", async () => {
    const browser = new TestBrowser();
    await signIn(browser, await seedWorkOSUser({ email: "ada@example.com" }));
    const link = await appSignInLink();

    const response = await browser.post(link.url, { intent: "continue" });

    expect(response.status).toBe(403);
  });
});

describe("an invite-only app", () => {
  it("tells an account that isn't on its list that it doesn't have access, without going back to the app", async () => {
    const browser = new TestBrowser();
    await signIn(browser, await seedWorkOSUser({ email: "ada@example.com" }));
    const link = await appSignInLink({ client_id: INVITE_ONLY_APP.id });

    const page = await browser.get(link.url);
    const continued = await browser.post(link.url, {
      csrf: await hiddenFieldValue(page.clone(), "csrf"),
      intent: "continue",
    });

    expect(page.status).toBe(403);
    expect(page.headers.get("Location")).toBeNull();
    expect(await pageText(page)).toContain("You don't have access to Fake Invite-only App");
    expect(continued.status).toBe(403);
  });

  it("lets in an account on its list", async () => {
    const ada = await seedWorkOSUser({ email: "ada@example.com", firstName: "Ada" });
    const browser = new TestBrowser();
    await signIn(browser, ada);
    await grantInviteOnlyAccess(ada);
    const link = await appSignInLink({ client_id: INVITE_ONLY_APP.id });

    const continued = await press(browser, link.url, "continue");

    expect(appCallback(continued).parameters.get("code")).toEqual(expect.any(String));
  });
});

describe("rate limiting", () => {
  it("refuses an IP address's 61st request to /authorize in a minute with Retry-After", async () => {
    await waitForTimeInThisRateLimitMinute();
    const browser = new TestBrowser();
    const { url } = await appSignInLink();
    const allowed = await Promise.all(Array.from({ length: 60 }, async () => (await browser.get(url)).status));

    const refused = await browser.get(url);

    expect(new Set(allowed)).toEqual(new Set([302]));
    expect(refused.status).toBe(429);
    expect(refused.headers.get("Retry-After")).toBe("60");
    expect((await new TestBrowser().get(url)).status).toBe(302);
  });

  it("counts an IPv6 /64 network as one sender across case, leading zeros and zone suffixes", async () => {
    await waitForTimeInThisRateLimitMinute();
    const browser = new TestBrowser("2001:0DB8:0001:0002:3:4:5:6%eth0");
    const { url } = await appSignInLink();
    await Promise.all(Array.from({ length: 60 }, async () => browser.get(url)));

    const sameNetwork = await new TestBrowser("2001:db8:1:2::9").get(url);

    expect(sameNetwork.status).toBe(429);
  });

  it("normalizes dotted and hex IPv4-mapped IPv6 addresses to the same IPv4 sender", async () => {
    await waitForTimeInThisRateLimitMinute();
    const browser = new TestBrowser("192.0.2.50");
    const { url } = await appSignInLink();
    await Promise.all(Array.from({ length: 60 }, async () => browser.get(url)));

    const dottedMapped = await new TestBrowser("::ffff:192.0.2.50").get(url);
    const hexMapped = await new TestBrowser("::ffff:c000:0232").get(url);

    expect([dottedMapped.status, hexMapped.status]).toEqual([429, 429]);
  });
});

async function expectRefusedOnOurOwnPage(response: Response) {
  expect(response.status).toBe(400);
  expect(response.headers.get("Location")).toBeNull();
  expect(await pageText(response)).toContain("This sign-in link isn't right");
}

async function browserSignedInToFakeApp(user: User): Promise<TestBrowser> {
  const browser = new TestBrowser();
  await signIn(browser, user);
  requireRedirect(await press(browser, (await appSignInLink()).url, "continue"));
  return browser;
}

/** Where the link with this text, in the page's main content, goes. */
async function linkTarget(html: string, text: string): Promise<string | null | undefined> {
  const [texts, targets] = await Promise.all([textsOf(html, "main a"), attributesOf(html, "main a", "href")]);
  return targets[texts.indexOf(text)];
}
