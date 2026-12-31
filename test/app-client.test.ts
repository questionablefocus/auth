import { addSessionCookies, type AuthClient } from "@questionablefocus/auth-client";
import { carriesSessionCookie, sessionCookieName } from "@questionablefocus/auth-client/cookies";
import type { User } from "@workos-inc/node";
import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

import { fakeAppAuth, FakeAppBrowser } from "./support/app-client";
import { continueToApp } from "./support/app-sign-in";
import { hiddenFieldValue, pageText, TestBrowser } from "./support/browser";
import { requireRedirect, signIn } from "./support/sign-in";
import { seedWorkOSUser } from "./support/workos-emulator";

const SESSION_COOKIE = "__Host-fake-app_session";
const FAKE_APP_HOME = "http://localhost:8788/";
const SIGN_IN_COOKIE = `${SESSION_COOKIE}_sign_in`;
/** Long enough for any session to be due a check with the auth service. */
const PAST_THE_REFRESH_INTERVAL_MS = 20;

describe("the shared app client, signing in through the auth service", () => {
  it("signs a person in from a page on the app and brings them back to it, signed in", async () => {
    const auth = fakeAppAuth();
    const { app, backInTheApp } = await signedInToTheApp(
      auth,
      await seedPerson(),
      "/auth/sign-in?return_to=%2Fplans%3Fday%3D2",
    );

    const { session, headers } = await auth.getSession(app.request("/plans?day=2"));

    expect(requireRedirect(backInTheApp)).toBe("/plans?day=2");
    expect(session).toEqual({
      accountId: expect.stringMatching(/^[0-9A-HJKMNP-TV-Z]{26}$/),
      email: expect.stringMatching(/^ada-.*@example\.com$/),
      emailVerified: true,
      name: "Ada Lovelace",
      picture: null,
    });
    expect(headers.getSetCookie()).toEqual([]);
  });

  it("keeps the session in an encrypted __Host- cookie that holds nothing readable", async () => {
    const { backInTheApp } = await signedInToTheApp(fakeAppAuth(), await seedPerson());

    const sessionCookie = backInTheApp.headers.getSetCookie().find((cookie) => cookie.startsWith(`${SESSION_COOKIE}=`));
    const value = sessionCookie?.split(/[=;]/)[1] ?? "";

    expect(sessionCookie).toMatch(/; Path=\/; Max-Age=2592000; HttpOnly; Secure; SameSite=Lax$/);
    expect(atob(value.replaceAll("-", "+").replaceAll("_", "/"))).not.toContain("example.com");
  });

  it.each([
    "https://evil.example/",
    "//evil.example/",
    "/\\evil.example/",
    "/\t/evil.example/",
    "/.//evil.example/",
    "/a/..//evil.example/",
    "/%2e//evil.example/",
    "/./\\evil.example/",
    "plans",
  ])("never sends the person anywhere but a page on the app (return_to %j goes home)", async (returnTo) => {
    const signInPath = `/auth/sign-in?return_to=${encodeURIComponent(returnTo)}`;

    const { backInTheApp } = await signedInToTheApp(fakeAppAuth(), await seedPerson(), signInPath);

    expect(requireRedirect(backInTheApp)).toBe("/");
  });

  it("checks back with the auth service once the session is older than the refresh interval", async () => {
    const auth = fakeAppAuth({ refreshAfterSeconds: 0.001 });
    const { app } = await signedInToTheApp(auth, await seedPerson());
    const firstCookie = app.cookies.get(SESSION_COOKIE);
    await pastTheRefreshInterval();

    const { session } = app.accept(await auth.getSession(app.request("/")));

    expect(session?.name).toBe("Ada Lovelace");
    expect(app.cookies.get(SESSION_COOKIE)).not.toBe(firstCookie);
  });

  it("signs the person out of the app at its next check once they've signed out of all apps", async () => {
    const auth = fakeAppAuth({ refreshAfterSeconds: 0.001 });
    const { app, browser } = await signedInToTheApp(auth, await seedPerson());
    await browser.post("/sign-out", { csrf: await hiddenFieldValue(await browser.get("/"), "csrf") });
    await pastTheRefreshInterval();

    const { session } = app.accept(await auth.getSession(app.request("/")));

    expect(session).toBeNull();
    expect(app.cookies.get(SESSION_COOKIE)).toBeUndefined();
  });

  describe("signing out of the app", () => {
    it("revokes its session with the auth service and clears the cookie", async () => {
      const auth = fakeAppAuth({ refreshAfterSeconds: 0.001 });
      const { app } = await signedInToTheApp(auth, await seedPerson());
      const signedInCookie = app.cookies.get(SESSION_COOKIE) ?? "";

      const signOut = app.accept(await auth.signOut(app.request("/auth/sign-out", { method: "POST" })));
      app.cookies.set(SESSION_COOKIE, signedInCookie);
      await pastTheRefreshInterval();

      expect(requireRedirect(signOut)).toBe("/");
      expect(signOut.headers.getSetCookie()).toEqual([
        `${SESSION_COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax`,
      ]);
      expect((await auth.getSession(app.request("/"))).session).toBeNull();
    });

    it("means the next sign-in from that browser asks who's continuing", async () => {
      const auth = fakeAppAuth();
      const { app, browser } = await signedInToTheApp(auth, await seedPerson());
      await auth.signOut(app.request("/auth/sign-out", { method: "POST" }));

      const nextSignIn = await browser.get(requireRedirect(await auth.signIn(app.request("/auth/sign-in"))));

      expect(await pageText(nextSignIn)).toContain("Not you?");
    });

    it("wins over a session the root middleware refreshed on the way in", async () => {
      const auth = fakeAppAuth({ refreshAfterSeconds: 0.001 });
      const { app } = await signedInToTheApp(auth, await seedPerson());
      await pastTheRefreshInterval();
      const signOutRequest = app.request("/auth/sign-out", { method: "POST" });

      const check = await auth.getSession(signOutRequest);
      app.accept(addSessionCookies(await auth.signOut(signOutRequest), check.headers));

      expect(check.headers.getSetCookie()).toHaveLength(1);
      expect(app.cookies.get(SESSION_COOKIE)).toBeUndefined();
      expect((await auth.getSession(app.request("/"))).session).toBeNull();
    });

    describe.each<[string, (auth: AuthClient, request: Request) => Promise<Response>]>([
      ["of the app", async (auth, request) => auth.signOut(request)],
      ["of all apps", async (auth, request) => auth.signOutOfAllApps(request)],
    ])("%s", (_signingOut, signOutWith) => {
      it.each([
        ["a GET", { method: "GET" }],
        ["a cross-site POST", { method: "POST", headers: { "Sec-Fetch-Site": "cross-site" } }],
        ["a POST from another of our apps", { method: "POST", headers: { "Sec-Fetch-Site": "same-site" } }],
      ])("is refused from %s", async (_, init) => {
        const auth = fakeAppAuth();
        const { app } = await signedInToTheApp(auth, await seedPerson());

        const signOut = await signOutWith(auth, app.request("/auth/sign-out", init));

        expect(signOut.status).toBe(403);
        expect(signOut.headers.getSetCookie()).toEqual([]);
        expect((await auth.getSession(app.request("/"))).session).not.toBeNull();
      });
    });
  });

  describe("signing out of all apps", () => {
    it("signs out of the app at once, then of every app at the auth service, and comes back to the app's home page", async () => {
      const auth = fakeAppAuth({ refreshAfterSeconds: 0.001 });
      const { app, browser } = await signedInToTheApp(auth, await seedPerson());
      const signedInCookie = app.cookies.get(SESSION_COOKIE) ?? "";

      const signOut = app.accept(
        await auth.signOutOfAllApps(app.request("/auth/sign-out-of-all-apps", { method: "POST" })),
      );
      const signOutOfAllApps = requireRedirect(signOut);
      const confirm = await browser.get(signOutOfAllApps);
      const backInTheApp = await browser.post(signOutOfAllApps, {
        csrf: await hiddenFieldValue(confirm.clone(), "csrf"),
      });
      app.cookies.set(SESSION_COOKIE, signedInCookie);
      await pastTheRefreshInterval();

      expect(signOut.headers.getSetCookie()).toEqual([
        `${SESSION_COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax`,
      ]);
      expect(signOutOfAllApps).toBe(
        `https://auth.test/sign-out?client_id=fake-app&post_logout_redirect_uri=${encodeURIComponent(FAKE_APP_HOME)}`,
      );
      expect(await pageText(confirm)).toContain("Sign out of all Questionable Focus apps?");
      expect(requireRedirect(backInTheApp)).toBe(FAKE_APP_HOME);
      expect(await pageText(await browser.get("/"))).toContain("Sign in");
      expect((await auth.getSession(app.request("/"))).session).toBeNull();
    });

    it("still goes on to sign out of every app when the app's own session has already ended", async () => {
      const signOut = await fakeAppAuth().signOutOfAllApps(
        new FakeAppBrowser().request("/auth/sign-out-of-all-apps", { method: "POST" }),
      );

      expect(requireRedirect(signOut)).toMatch(/^https:\/\/auth\.test\/sign-out\?client_id=fake-app&/);
    });
  });

  describe("telling signed-in requests apart without loading the client", () => {
    it("knows a request carries the session cookie once the person has signed in, and not after they sign out", async () => {
      const auth = fakeAppAuth();
      const { app, callback } = await callbackFor(auth, await seedPerson());
      const midSignIn = app.request("/");
      app.accept((await auth.handleCallback(app.request(callback.href))).response);
      const signedIn = app.request("/");
      app.accept(await auth.signOut(app.request("/auth/sign-out", { method: "POST" })));

      expect(carriesSessionCookie(midSignIn, sessionCookieName("fake-app"))).toBe(false);
      expect(carriesSessionCookie(signedIn, sessionCookieName("fake-app"))).toBe(true);
      expect(carriesSessionCookie(app.request("/"), sessionCookieName("fake-app"))).toBe(false);
      expect(carriesSessionCookie(new FakeAppBrowser().request("/"), sessionCookieName("fake-app"))).toBe(false);
    });
  });

  it("neither trusts nor ends a session it can't check because the auth service can't be reached", async () => {
    const { app } = await signedInToTheApp(fakeAppAuth(), await seedPerson());
    const unreachable = fakeAppAuth({
      refreshAfterSeconds: 0.001,
      fetch: async () => Promise.reject(new TypeError("Network connection lost")),
    });
    await pastTheRefreshInterval();

    const { session, headers } = await unreachable.getSession(app.request("/"));

    expect(session).toBeNull();
    expect(headers.getSetCookie()).toEqual([]);
  });

  it("keeps the new refresh token when it can't fetch the keys to check the refreshed ID token", async () => {
    const { app } = await signedInToTheApp(fakeAppAuth(), await seedPerson());
    const beforeTheCheck = app.cookies.get(SESSION_COOKIE);
    const keysUnreachable = fakeAppAuth({
      refreshAfterSeconds: 0.001,
      fetch: async (input, init) => {
        const request = new Request(input, init);
        if (request.url.endsWith("/.well-known/jwks.json")) throw new TypeError("Network connection lost");
        return exports.default.fetch(request);
      },
    });
    await pastTheRefreshInterval();

    const unchecked = app.accept(await keysUnreachable.getSession(app.request("/")));
    const nextCheck = await fakeAppAuth({ refreshAfterSeconds: 0.001 }).getSession(app.request("/"));

    expect(unchecked.session).toBeNull();
    expect(app.cookies.get(SESSION_COOKIE)).not.toBe(beforeTheCheck);
    expect(nextCheck.session?.name).toBe("Ada Lovelace");
  });

  describe("acting on the person as they sign in", () => {
    it("hands the app the session the sign-in starts, the same one it reads afterwards", async () => {
      const auth = fakeAppAuth();
      const { app, callback } = await callbackFor(auth, await seedPerson());

      const { session, response } = await auth.handleCallback(app.request(callback.href));
      app.accept(response);

      expect(session).toMatchObject({ email: expect.stringMatching(/^ada-.*@example\.com$/), name: "Ada Lovelace" });
      expect((await auth.getSession(app.request("/"))).session).toEqual(session);
    });

    it("lets the app set its own cookies and send the person to another page on it, still signed in", async () => {
      const auth = fakeAppAuth();
      const { app, callback } = await callbackFor(auth, await seedPerson(), "/auth/sign-in?return_to=%2Fplans");

      const { response } = await auth.handleCallback(app.request(callback.href));
      response.headers.append("Set-Cookie", "__Host-fake-app_player=a-fresh-player; Path=/; HttpOnly; Secure");
      response.headers.set("Location", "/welcome");
      const backInTheApp = app.accept(response);

      expect(requireRedirect(backInTheApp)).toBe("/welcome");
      expect(app.cookies.get("__Host-fake-app_player")).toBe("a-fresh-player");
      expect((await auth.getSession(app.request("/"))).session?.name).toBe("Ada Lovelace");
    });

    it("leaves the person signed out of the app when its work fails before it returns the response", async () => {
      const auth = fakeAppAuth();
      const { app, browser, callback } = await callbackFor(auth, await seedPerson());

      const { response: neverReturned } = await auth.handleCallback(app.request(callback.href));
      const afterTheFailure = (await auth.getSession(app.request("/"))).session;
      const signInAgain = requireRedirect(app.accept(await auth.signIn(app.request("/auth/sign-in"))));
      const toApp = await continueToApp(browser, signInAgain);
      app.accept((await auth.handleCallback(app.request(requireRedirect(toApp)))).response);

      expect(neverReturned.headers.getSetCookie()).not.toEqual([]);
      expect(afterTheFailure).toBeNull();
      expect((await auth.getSession(app.request("/"))).session?.name).toBe("Ada Lovelace");
    });
  });

  describe("refuses a callback", () => {
    it("whose state isn't the one this browser's sign-in sent", async () => {
      const auth = fakeAppAuth();
      const { app, callback } = await callbackFor(auth, await seedPerson());
      callback.searchParams.set("state", "someone-elses-state");

      await expect(auth.handleCallback(app.request(callback.href))).rejects.toMatchObject({ problem: "mismatched" });
    });

    it("when this browser has no sign-in in progress", async () => {
      const auth = fakeAppAuth();
      const { callback } = await callbackFor(auth, await seedPerson());

      await expect(auth.handleCallback(new FakeAppBrowser().request(callback.href))).rejects.toMatchObject({
        problem: "expired",
      });
    });

    it("whose code has already been used", async () => {
      const auth = fakeAppAuth();
      const { app, callback } = await callbackFor(auth, await seedPerson());
      const signInCookie = app.cookies.get(SIGN_IN_COOKIE) ?? "";
      await auth.handleCallback(app.request(callback.href));
      app.cookies.set(SIGN_IN_COOKIE, signInCookie);

      await expect(auth.handleCallback(app.request(callback.href))).rejects.toMatchObject({ problem: "expired" });
    });
  });
});

async function seedPerson(): Promise<User> {
  return seedWorkOSUser({ email: "ada@example.com", firstName: "Ada", lastName: "Lovelace", emailVerified: true });
}

/**
 * `user`, signed in to the auth service in a new browser, starts signing in to the fake app at `signInPath` and
 * continues, as far as the app's callback.
 */
async function callbackFor(auth: AuthClient, user: User, signInPath = "/auth/sign-in") {
  const browser = new TestBrowser();
  await signIn(browser, user);
  const app = new FakeAppBrowser();
  const authorizeUrl = requireRedirect(app.accept(await auth.signIn(app.request(signInPath))));
  const toApp = await continueToApp(browser, authorizeUrl);
  return { app, browser, callback: new URL(requireRedirect(toApp)) };
}

/** The whole sign-in to the fake app, from `signInPath` to the callback's redirect back into the app. */
async function signedInToTheApp(auth: AuthClient, user: User, signInPath?: string) {
  const { app, browser, callback } = await callbackFor(auth, user, signInPath);
  const backInTheApp = app.accept((await auth.handleCallback(app.request(callback.href))).response);
  return { app, browser, backInTheApp };
}

async function pastTheRefreshInterval(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, PAST_THE_REFRESH_INTERVAL_MS));
}
