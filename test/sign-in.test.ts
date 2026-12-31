import { afterEach, describe, expect, it, vi } from "vitest";

import { appSignInLink } from "./support/app-sign-in";
import { hiddenFieldValue, pageText, TestBrowser } from "./support/browser";
import { parseSetCookie, type SetCookie } from "./support/cookie-jar";
import { isSignedIn, pressContinueWith, requireRedirect, signIn, signInAtWorkOS, signOut } from "./support/sign-in";
import { activeWorkOSSessionsOf, seedWorkOSUser, updateWorkOSUser } from "./support/workos-emulator";

const DAY = 24 * 60 * 60 * 1000;
/** How long a sign-in lasts: 400 days, the longest a browser keeps a cookie. */
const SESSION_LIFETIME = 400 * DAY;

afterEach(() => {
  vi.useRealTimers();
});

describe("signing in with Google or Microsoft", () => {
  it("creates the account on a first sign-in and shows it, signed in", async () => {
    const ada = await seedWorkOSUser({ email: "ada@example.com", firstName: "Ada", lastName: "Lovelace" });
    const browser = new TestBrowser();

    const callback = await signIn(browser, ada);

    expect(requireRedirect(callback)).toBe("/");
    const cookies = cookiesSetBy(callback);
    for (const cookie of cookies) expectSecureCookie(cookie);
    expect(cookies.find((cookie) => cookie.value)?.attributes.get("max-age")).toBe(String(SESSION_LIFETIME / 1000));
    const accountPage = await pageText(await browser.get("/"));
    expect(accountPage).toContain("Your account");
    expect(accountPage).toContain("Ada Lovelace");
    expect(accountPage).toContain(ada.email);
    expect(accountPage).toContain("Sign out");
  });

  it("finds the same account on a later sign-in, with a new session and the person's latest details", async () => {
    const grace = await seedWorkOSUser({ email: "grace@example.com", firstName: "Grace", lastName: "Brewster" });
    const laptop = new TestBrowser();
    await signIn(laptop, grace, "microsoft");
    await updateWorkOSUser({ userId: grace.id, lastName: "Hopper" });
    const phone = new TestBrowser();

    await signIn(phone, grace, "microsoft");

    expect(await pageText(await phone.get("/"))).toContain("Grace Hopper");
    expect(await pageText(await laptop.get("/"))).toContain("Grace Hopper");
    await signOut(phone);
    expect(await isSignedIn(laptop)).toBe(true);
  });

  it("starts a new session when signing in again after signing out", async () => {
    const ada = await seedWorkOSUser({ email: "ada@example.com" });
    const browser = new TestBrowser();
    await signIn(browser, ada);
    const withTheFirstSession = browser.clone();
    await signOut(browser);

    await signIn(browser, ada);

    expect(await isSignedIn(browser)).toBe(true);
    expect(await isSignedIn(withTheFirstSession)).toBe(false);
  });

  it("refuses a callback whose state isn't the one this browser's sign-in started with, and keeps that sign-in", async () => {
    const ada = await seedWorkOSUser({ email: "ada@example.com" });
    const browser = new TestBrowser();
    const callbackUrl = await signInAtWorkOS(await pressContinueWith(browser, "google"), ada);
    const forgedCallbackUrl = new URL(callbackUrl);
    forgedCallbackUrl.searchParams.set("state", "someone-elses-state");

    const forgedCallback = await browser.get(forgedCallbackUrl.href);

    await expectRefusedAsExpired(forgedCallback, browser);
    expect(requireRedirect(await browser.get(callbackUrl))).toBe("/");
  });

  it("refuses a callback in a browser that didn't start the sign-in", async () => {
    const ada = await seedWorkOSUser({ email: "ada@example.com" });
    const callbackUrl = await signInAtWorkOS(await pressContinueWith(new TestBrowser(), "google"), ada);
    const otherBrowser = new TestBrowser();

    const callback = await otherBrowser.get(callbackUrl);

    await expectRefusedAsExpired(callback, otherBrowser);
  });

  it("refuses a sign-in finished more than 10 minutes after it started", async () => {
    const ada = await seedWorkOSUser({ email: "ada@example.com" });
    const browser = new TestBrowser();
    const callbackUrl = await signInAtWorkOS(await pressContinueWith(browser, "google"), ada);
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 10 * 60 * 1000 + 1 });

    const callback = await browser.get(callbackUrl);

    await expectRefusedAsExpired(callback, browser);
  });

  it("refuses a callback used once already", async () => {
    const ada = await seedWorkOSUser({ email: "ada@example.com" });
    const browser = new TestBrowser();
    const callbackUrl = await signInAtWorkOS(await pressContinueWith(browser, "google"), ada);
    const replayingBrowser = browser.clone();
    await browser.get(callbackUrl);

    const replay = await replayingBrowser.get(callbackUrl);

    await expectRefusedAsExpired(replay, replayingBrowser);
  });

  it("explains a cancelled sign-in, or a provider's error, without signing in", async () => {
    const browser = new TestBrowser();
    const state = new URL(requireRedirect(await pressContinueWith(browser, "google"))).searchParams.get("state");

    const cancelled = await browser.get(`/callback/workos?error=access_denied&state=${state}`);
    const providerError = await new TestBrowser().get("/callback/workos?error=server_error&error_description=Boom");

    expect(cancelled.status).toBe(400);
    expect(await pageText(cancelled)).toContain("Sign-in cancelled");
    expect(providerError.status).toBe(400);
    const providerErrorPage = await pageText(providerError);
    expect(providerErrorPage).toContain("We couldn't sign you in");
    expect(providerErrorPage).not.toContain("Boom");
    expect(await isSignedIn(browser)).toBe(false);
  });

  it("lets a provider's error use up the sign-in it answers, so its callback can't finish it afterwards", async () => {
    const browser = new TestBrowser();
    const callbackUrl = await signInAtWorkOS(
      await pressContinueWith(browser, "google"),
      await seedWorkOSUser({ email: "ada@example.com" }),
    );
    const state = new URL(callbackUrl).searchParams.get("state");
    const withTheSignInCookie = browser.clone();

    const providerError = await browser.get(`/callback/workos?error=server_error&state=${state}`);
    const callback = await withTheSignInCookie.get(callbackUrl);

    expect(providerError.status).toBe(400);
    await expectRefusedAsExpired(callback, withTheSignInCookie);
  });

  it("refuses a callback with a code WorkOS won't take as an expired sign-in, not as WorkOS failing", async () => {
    const browser = new TestBrowser();
    const callbackUrl = new URL(
      await signInAtWorkOS(
        await pressContinueWith(browser, "google"),
        await seedWorkOSUser({ email: "ada@example.com" }),
      ),
    );
    callbackUrl.searchParams.set("code", "not-a-code-workos-issued");

    await expectRefusedAsExpired(await browser.get(callbackUrl.href), browser);
  });

  it("replaces the session a browser already has when someone else signs in on it, ending its WorkOS session", async () => {
    const ada = await seedWorkOSUser({ email: "ada@example.com" });
    const grace = await seedWorkOSUser({ email: "grace@example.com" });
    const browser = new TestBrowser();
    await signIn(browser, ada);
    const withAdasSession = browser.clone();
    expect(await activeWorkOSSessionsOf(ada)).toHaveLength(1);

    await browser.get(await signInAtWorkOS(await pressContinueOnASignInPageLeftOpen(browser), grace));

    expect(await pageText(await browser.get("/"))).toContain(grace.email);
    expect(await isSignedIn(withAdasSession)).toBe(false);
    await vi.waitFor(async () => expect(await activeWorkOSSessionsOf(ada)).toHaveLength(0), { timeout: 5_000 });
  }, 10_000);

  it("keeps a person signed in for 400 days, the longest a browser keeps a cookie", async () => {
    const browser = new TestBrowser();
    await signIn(browser, await seedWorkOSUser({ email: "ada@example.com" }));
    const signedInAt = Date.now();

    vi.useFakeTimers({ toFake: ["Date"], now: signedInAt + SESSION_LIFETIME - 60_000 });
    const justBefore = await isSignedIn(browser);
    vi.setSystemTime(signedInAt + SESSION_LIFETIME + 1_000);
    const justAfter = await isSignedIn(browser);

    expect([justBefore, justAfter]).toEqual([true, false]);
  });

  it("refuses a provider it doesn't sign in with", async () => {
    const browser = new TestBrowser();
    const csrf = await csrfTokenOf(browser);

    expect((await browser.post("/sign-in", { csrf, provider: "github" })).status).toBe(400);
  });

  it("refuses a callback with this browser's state but no code as an expired sign-in, using that sign-in up", async () => {
    const browser = new TestBrowser();
    const state = new URL(requireRedirect(await pressContinueWith(browser, "google"))).searchParams.get("state");

    const callback = await browser.get(`/callback/workos?state=${state}`);

    expect(cookiesSetBy(callback).map((cookie) => cookie.attributes.get("max-age"))).toContain("0");
    await expectRefusedAsExpired(callback, browser);
  });

  it("sends an app's sign-in page with a link that no longer checks out to /authorize, which explains it", async () => {
    const browser = new TestBrowser();
    const link = await appSignInLink({ redirect_uri: "https://attacker.example/auth/callback" });

    const toAuthorize = requireRedirect(await browser.get(link.url.replace("/authorize", "/sign-in")));

    expect(toAuthorize).toMatch(/^\/authorize\?/);
    expect(await pageText(await browser.get(toAuthorize))).toContain("This sign-in link isn't right");
  });

  it("sends a signed-in person from the sign-in page to their account", async () => {
    const browser = new TestBrowser();
    await signIn(browser, await seedWorkOSUser({ email: "ada@example.com" }));

    expect(requireRedirect(await browser.get("/sign-in"))).toBe("/");
  });
});

describe("signing out", () => {
  it("revokes the session, so its cookie no longer signs anyone in, and ends the WorkOS session too", async () => {
    const browser = new TestBrowser();
    const ada = await seedWorkOSUser({ email: "ada@example.com" });
    const session = cookiesSetBy(await signIn(browser, ada)).find((cookie) => cookie.value);
    const browserReplayingTheCookie = browser.clone();
    expect(await activeWorkOSSessionsOf(ada)).toHaveLength(1);

    const signedOut = await signOut(browser);

    expect(requireRedirect(signedOut)).toBe("/");
    const cleared = cookiesSetBy(signedOut);
    for (const cookie of cleared) expectSecureCookie(cookie);
    expect(cleared.find((cookie) => cookie.name === session?.name)?.attributes.get("max-age")).toBe("0");
    expect(await isSignedIn(browserReplayingTheCookie)).toBe(false);
    // Ended in the background, after the response, so it may take a moment.
    await vi.waitFor(async () => expect(await activeWorkOSSessionsOf(ada)).toHaveLength(0), { timeout: 5_000 });
  }, 10_000);
});

describe("forms", () => {
  it("refuse a POST without this browser's CSRF token", async () => {
    const browser = new TestBrowser();
    await signIn(browser, await seedWorkOSUser({ email: "ada@example.com" }));
    const anotherBrowsersToken = await csrfTokenOf(new TestBrowser());

    const signInWithoutToken = await browser.post("/sign-in", { provider: "google" });
    const signOutWithWrongToken = await browser.post("/sign-out", { csrf: anotherBrowsersToken });

    expect(signInWithoutToken.status).toBe(403);
    expect(signOutWithWrongToken.status).toBe(403);
    expect(await isSignedIn(browser)).toBe(true);
  });

  it("refuse a POST from another site, even with the token", async () => {
    const browser = new TestBrowser();
    const csrf = await csrfTokenOf(browser);

    const response = await browser.post("/sign-in", { csrf, provider: "google" }, { "Sec-Fetch-Site": "cross-site" });

    expect(response.status).toBe(403);
  });
});

describe("every response", () => {
  it("forbids framing, plugins, base URLs and MIME sniffing, keeps referrers on this site, insists on HTTPS and is never cached", async () => {
    const signedIn = new TestBrowser();
    await signIn(signedIn, await seedWorkOSUser({ email: "ada@example.com" }));
    const responses = [
      await signedIn.get("/"),
      await new TestBrowser().get("/"),
      await new TestBrowser().get("/sign-in"),
      await new TestBrowser().get("/callback/workos?state=nothing"),
      await new TestBrowser().get("/no-such-page"),
      await new TestBrowser().get("/authorize"),
      await new TestBrowser().get("/userinfo"),
    ];

    for (const response of responses) {
      const contentSecurityPolicy = response.headers.get("Content-Security-Policy");
      for (const directive of ["frame-ancestors 'none'", "object-src 'none'", "base-uri 'none'"]) {
        expect(contentSecurityPolicy).toContain(directive);
      }
      expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
      expect(response.headers.get("Referrer-Policy")).toBe("same-origin");
      expect(response.headers.get("Strict-Transport-Security")).toBe("max-age=63072000; includeSubDomains");
      expect(response.headers.get("Cache-Control")).toBe("no-store");
    }
  });
});

async function expectRefusedAsExpired(callback: Response, browser: TestBrowser) {
  expect(callback.status).toBe(400);
  expect(await pageText(callback)).toContain("This sign-in has expired");
  expect(await isSignedIn(browser)).toBe(false);
}

/** A cookie only this origin can set or read, kept from scripts and plain HTTP, and not sent by other sites' forms. */
function expectSecureCookie({ name, attributes }: SetCookie) {
  expect(name).toMatch(/^__Host-/);
  expect(attributes.get("path")).toBe("/");
  expect(attributes.has("domain")).toBe(false);
  expect(attributes.has("httponly")).toBe(true);
  expect(attributes.has("secure")).toBe(true);
  expect(attributes.get("samesite")?.toLowerCase()).toBe("lax");
}

function cookiesSetBy(response: Response): SetCookie[] {
  return response.headers.getSetCookie().map(parseSetCookie);
}

/**
 * Presses "Continue with Google" on a sign-in page opened before this browser signed in, say in another tab: opened
 * now, the sign-in page would send a signed-in person to their account instead.
 */
async function pressContinueOnASignInPageLeftOpen(browser: TestBrowser): Promise<Response> {
  const csrf = await hiddenFieldValue(await browser.get("/"), "csrf");
  return browser.post("/sign-in", { csrf, provider: "google" });
}

async function csrfTokenOf(browser: TestBrowser): Promise<string> {
  return hiddenFieldValue(await browser.get("/sign-in"), "csrf");
}
