import type { AuthClient } from "@questionablefocus/auth-client";
import type { User } from "@workos-inc/node";
import { describe, expect, it } from "vitest";

import { fakeAppAuth, FakeAppBrowser } from "./support/app-client";
import { press } from "./support/app-sign-in";
import { hiddenFieldValue, TestBrowser } from "./support/browser";
import { requireRedirect, signIn } from "./support/sign-in";
import { seedWorkOSUser } from "./support/workos-emulator";

const SESSION_COOKIE = "__Host-fake-app_session";
/** Long enough for any session to be due a check with the auth service. */
const PAST_THE_REFRESH_INTERVAL_MS = 20;

describe("the shared app client, signing in through the auth service", () => {
  it("signs a person in from a page on the app and brings them back to it, signed in", async () => {
    const auth = fakeAppAuth();
    const { app } = await signedInToTheApp(
      auth,
      await seedPerson(),
      "/auth/sign-in?return_to=%2Fplans%2Fmine%3Fday%3D2",
    );

    const { session, headers } = await auth.getSession(app.request("/plans/mine?day=2"));

    expect(app.lastRedirect).toBe("/plans/mine?day=2");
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
    const { app } = await signedInToTheApp(fakeAppAuth(), await seedPerson());

    const sessionCookie = app.setCookies.find((setCookie) => setCookie.startsWith(`${SESSION_COOKIE}=`)) ?? "";

    expect(sessionCookie).toMatch(/; Path=\/; Max-Age=2592000; HttpOnly; Secure; SameSite=Lax$/);
    expect(atob(sessionCookie.split(/[=;]/)[1]?.replaceAll("-", "+").replaceAll("_", "/") ?? "")).not.toContain(
      "example.com",
    );
  });

  it.each(["https://evil.example/", "//evil.example/", "/\\evil.example/", "/\t/evil.example/", "plans"])(
    "never sends the person anywhere but a page on the app (return_to %j goes home)",
    async (returnTo) => {
      const { app } = await signedInToTheApp(
        fakeAppAuth(),
        await seedPerson(),
        `/auth/sign-in?return_to=${encodeURIComponent(returnTo)}`,
      );

      expect(app.lastRedirect).toBe("/");
    },
  );

  it("checks back with the auth service once the session is older than the refresh interval", async () => {
    const auth = fakeAppAuth({ refreshAfterSeconds: 0.001 });
    const { app } = await signedInToTheApp(auth, await seedPerson());
    const firstCookie = app.cookie(SESSION_COOKIE);
    await pastTheRefreshInterval();

    const { session } = app.accept(await auth.getSession(app.request("/")));

    expect(session?.name).toBe("Ada Lovelace");
    expect(app.cookie(SESSION_COOKIE)).not.toBe(firstCookie);
  });

  it("signs the person out of the app at its next check once they've signed out of all apps", async () => {
    const auth = fakeAppAuth({ refreshAfterSeconds: 0.001 });
    const { app, browser } = await signedInToTheApp(auth, await seedPerson());
    await browser.post("/sign-out", { csrf: await hiddenFieldValue(await browser.get("/"), "csrf") });
    await pastTheRefreshInterval();

    const { session } = app.accept(await auth.getSession(app.request("/")));

    expect(session).toBeNull();
    expect(app.cookie(SESSION_COOKIE)).toBeUndefined();
  });

  it("signing out of the app revokes its session, and the next sign-in asks who's continuing", async () => {
    const auth = fakeAppAuth({ refreshAfterSeconds: 0.001 });
    const { app, browser } = await signedInToTheApp(auth, await seedPerson());
    const signedInCookie = app.cookie(SESSION_COOKIE) ?? "";

    const signOut = app.accept(await auth.signOut(app.request("/auth/sign-out", { method: "POST" })));
    const nextSignIn = await browser.get(requireRedirect(await auth.signIn(app.request("/auth/sign-in"))));
    app.setCookie(SESSION_COOKIE, signedInCookie);
    await pastTheRefreshInterval();

    expect(requireRedirect(signOut)).toBe("/");
    expect(nextSignIn.status).toBe(200);
    expect((await auth.getSession(app.request("/"))).session).toBeNull();
  });

  it("offers the auth service's “Sign out of all apps” page, coming back to the app's home page", () => {
    const url = new URL(fakeAppAuth().signOutOfAllAppsUrl(new FakeAppBrowser().request("/signed-out")));

    expect(`${url.origin}${url.pathname}`).toBe("https://auth.test/sign-out");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: "fake-app",
      post_logout_redirect_uri: "http://localhost:8788/",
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
      const signInCookie = app.cookie(`${SESSION_COOKIE}_sign_in`) ?? "";
      await auth.handleCallback(app.request(callback.href));
      app.setCookie(`${SESSION_COOKIE}_sign_in`, signInCookie);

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
  const app = new RecordingAppBrowser();
  const authorizeUrl = requireRedirect(app.accept(await auth.signIn(app.request(signInPath))));
  const authorizePage = await browser.get(authorizeUrl);
  const toApp = authorizePage.status === 302 ? authorizePage : await press(browser, authorizeUrl, "continue");
  return { app, browser, callback: new URL(requireRedirect(toApp)) };
}

/** The whole sign-in to the fake app, from `signInPath` to the callback's redirect back into the app. */
async function signedInToTheApp(auth: AuthClient, user: User, signInPath?: string) {
  const { app, browser, callback } = await callbackFor(auth, user, signInPath);
  app.accept(await auth.handleCallback(app.request(callback.href)));
  return { app, browser };
}

/** The fake app's browser, also remembering the last response's redirect and cookies. */
class RecordingAppBrowser extends FakeAppBrowser {
  lastRedirect: string | null = null;
  setCookies: string[] = [];

  override accept<T extends Response | { headers: Headers }>(response: T): T {
    this.lastRedirect = response.headers.get("Location");
    this.setCookies = response.headers.getSetCookie();
    return super.accept(response);
  }
}

async function pastTheRefreshInterval(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, PAST_THE_REFRESH_INTERVAL_MS));
}
