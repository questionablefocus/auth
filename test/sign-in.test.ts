import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createWorkOSClient } from "~/lib/workos.server";

import { hiddenFieldValue, pageText, TestBrowser } from "./support/browser";
import { pressContinueWith, requireRedirect, signIn, signInAtWorkOS } from "./support/sign-in";
import { seedWorkOSUser } from "./support/workos-emulator";

const SESSION_COOKIE = "__Host-qf_session";
const SIGN_IN_COOKIE = "__Host-qf_sign_in";

afterEach(() => {
  vi.useRealTimers();
});

describe("signing in with Google or Microsoft", () => {
  it("creates the account on a first sign-in and shows it, signed in", async () => {
    const ada = await seedWorkOSUser({ email: "ada@example.com", firstName: "Ada", lastName: "Lovelace" });
    const browser = new TestBrowser();

    const callback = await signIn(browser, ada);

    expect(requireRedirect(callback)).toBe("/");
    expect(callback.headers.getSetCookie()).toContainEqual(
      expect.stringMatching(/^__Host-qf_session=[\w-]{43}; Path=\/; Max-Age=34560000; HttpOnly; Secure; SameSite=Lax$/),
    );
    expect(browser.cookie(SIGN_IN_COOKIE)).toBeUndefined();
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
    await createWorkOSClient(env).userManagement.updateUser({ userId: grace.id, lastName: "Hopper" });
    const phone = new TestBrowser();

    await signIn(phone, grace, "microsoft");

    expect(phone.cookie(SESSION_COOKIE)).toBeDefined();
    expect(phone.cookie(SESSION_COOKIE)).not.toBe(laptop.cookie(SESSION_COOKIE));
    expect(await pageText(await phone.get("/"))).toContain("Grace Hopper");
    expect(await pageText(await laptop.get("/"))).toContain("Grace Hopper");
    const accounts = await env.CORE_DB.prepare("SELECT id FROM accounts WHERE workos_user_id = ?").bind(grace.id).all();
    expect(accounts.results).toHaveLength(1);
  });

  it("starts a new session when signing in again after signing out", async () => {
    const ada = await seedWorkOSUser({ email: "ada@example.com" });
    const browser = new TestBrowser();
    await signIn(browser, ada);
    const firstSession = browser.cookie(SESSION_COOKIE);
    await signOutOf(browser);

    await signIn(browser, ada);

    expect(browser.cookie(SESSION_COOKIE)).toBeDefined();
    expect(browser.cookie(SESSION_COOKIE)).not.toBe(firstSession);
    expect(await pageText(await browser.get("/"))).toContain("Your account");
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
    const signInCookie = browser.cookie(SIGN_IN_COOKIE) ?? "";
    await browser.get(callbackUrl);
    const replayingBrowser = new TestBrowser();
    replayingBrowser.setCookie(SIGN_IN_COOKIE, signInCookie);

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
    expect(browser.cookie(SESSION_COOKIE)).toBeUndefined();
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
    await signIn(browser, ada);
    const session = browser.cookie(SESSION_COOKIE) ?? "";
    expect(await activeWorkOSSessionsOf(ada.id)).toHaveLength(1);

    const signOut = await signOutOf(browser);

    expect(requireRedirect(signOut)).toBe("/");
    expect(signOut.headers.getSetCookie()).toContain(
      `${SESSION_COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax`,
    );
    const browserReplayingTheCookie = new TestBrowser();
    browserReplayingTheCookie.setCookie(SESSION_COOKIE, session);
    const page = await pageText(await browserReplayingTheCookie.get("/"));
    expect(page).not.toContain("Your account");
    expect(page).toContain("Sign in");
    await vi.waitFor(async () => expect(await activeWorkOSSessionsOf(ada.id)).toHaveLength(0));
  });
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
    expect(await pageText(await browser.get("/"))).toContain("Your account");
  });

  it("refuse a POST from another site, even with the token", async () => {
    const browser = new TestBrowser();
    const csrf = await csrfTokenOf(browser);

    const response = await browser.post("/sign-in", { csrf, provider: "google" }, { "Sec-Fetch-Site": "cross-site" });

    expect(response.status).toBe(403);
  });
});

describe("every response", () => {
  it("forbids framing, keeps referrers on this site, insists on HTTPS and is never cached", async () => {
    const signedIn = new TestBrowser();
    await signIn(signedIn, await seedWorkOSUser({ email: "ada@example.com" }));
    const responses = [
      await signedIn.get("/"),
      await new TestBrowser().get("/"),
      await new TestBrowser().get("/sign-in"),
      await new TestBrowser().get("/callback/workos?state=nothing"),
      await new TestBrowser().get("/no-such-page"),
    ];

    for (const response of responses) {
      expect(response.headers.get("Content-Security-Policy")).toContain("frame-ancestors 'none'");
      expect(response.headers.get("Referrer-Policy")).toBe("same-origin");
      expect(response.headers.get("Strict-Transport-Security")).toBe("max-age=63072000; includeSubDomains");
      expect(response.headers.get("Cache-Control")).toBe("no-store");
    }
  });
});

async function expectRefusedAsExpired(callback: Response, browser: TestBrowser) {
  expect(callback.status).toBe(400);
  expect(await pageText(callback)).toContain("This sign-in has expired");
  expect(browser.cookie(SESSION_COOKIE)).toBeUndefined();
}

async function csrfTokenOf(browser: TestBrowser): Promise<string> {
  return hiddenFieldValue(await browser.get("/sign-in"), "csrf");
}

async function signOutOf(browser: TestBrowser): Promise<Response> {
  const csrf = await hiddenFieldValue(await browser.get("/"), "csrf");
  return browser.post("/sign-out", { csrf });
}

async function activeWorkOSSessionsOf(workosUserId: string) {
  const sessions = await createWorkOSClient(env).userManagement.listSessions(workosUserId);
  return sessions.data.filter((workosSession) => workosSession.status === "active");
}
