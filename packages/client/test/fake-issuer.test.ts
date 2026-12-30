import { type AuthClient, createAuthClient } from "@questionablefocus/auth-client";
import { createFakeIssuer, type FakeIssuer, type FakeIssuerOptions } from "@questionablefocus/auth-client/testing";
import { startFakeIssuer } from "@questionablefocus/auth-client/testing/node";
import { describe, expect, it } from "vitest";

const APP = {
  clientId: "hiking",
  clientSecret: "a-client-secret-for-these-tests-only-0123456789",
  redirectUris: ["https://hiking.test/auth/callback"],
};
const ULID_SHAPED = /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/;

describe("the fake issuer, with the client", () => {
  it("signs the test person in and brings them back to the page they started from", async () => {
    const { auth, issuer } = fakeIssuerAndClient();
    const app = new AppBrowser();

    const backInTheApp = await signInToTheApp(auth, issuer, app, "/auth/sign-in?return_to=%2Fplans");
    const { session } = await auth.getSession(app.request("/plans"));

    expect(backInTheApp.headers.get("Location")).toBe("/plans");
    expect(session).toEqual({
      accountId: expect.stringMatching(ULID_SHAPED),
      email: "test-person@example.com",
      emailVerified: true,
      name: "Test Person",
      picture: null,
    });
  });

  it("signs in the person it's given, or whoever login_hint names, with the same account every time", async () => {
    const { auth, issuer } = fakeIssuerAndClient({ person: { email: "ada@example.com", name: "Ada Lovelace" } });
    const [ada, adaAgain, grace] = [new AppBrowser(), new AppBrowser(), new AppBrowser()];
    await signInToTheApp(auth, issuer, ada);
    await signInToTheApp(auth, issuer, adaAgain);
    await signInToTheApp(auth, issuer, grace, "/auth/sign-in", "grace@example.com");

    const sessions = await Promise.all([ada, adaAgain, grace].map(async (app) => sessionOf(auth, app)));

    expect(sessions.map((session) => session?.email)).toEqual([
      "ada@example.com",
      "ada@example.com",
      "grace@example.com",
    ]);
    expect(sessions[0]?.accountId).toBe(sessions[1]?.accountId);
    expect(sessions[2]?.accountId).toMatch(ULID_SHAPED);
    expect(sessions[2]?.accountId).not.toBe(sessions[0]?.accountId);
  });

  it("keeps the person signed in through refreshes, until they sign out of all apps", async () => {
    const { auth, issuer } = fakeIssuerAndClient({}, { refreshAfterSeconds: 0.001 });
    const app = new AppBrowser();
    await signInToTheApp(auth, issuer, app);
    await pastTheRefreshInterval();
    const refreshed = await sessionOf(auth, app);

    issuer.signOutEverywhere();
    await pastTheRefreshInterval();

    expect(refreshed?.email).toBe("test-person@example.com");
    expect(await sessionOf(auth, app)).toBeNull();
  });

  it("follows the client's “Sign out of all apps” link back to the app, signing the person out", async () => {
    const { auth, issuer } = fakeIssuerAndClient({}, { refreshAfterSeconds: 0.001 });
    const app = new AppBrowser();
    await signInToTheApp(auth, issuer, app);

    const signOut = await issuer.fetch(new Request(auth.signOutOfAllAppsUrl(app.request("/signed-out"))));
    await pastTheRefreshInterval();

    expect(signOut.headers.get("Location")).toBe("https://hiking.test/");
    expect(await sessionOf(auth, app)).toBeNull();
  });

  it("revokes the session when the person signs out of the app", async () => {
    const { auth, issuer } = fakeIssuerAndClient({}, { refreshAfterSeconds: 0.001 });
    const app = new AppBrowser();
    await signInToTheApp(auth, issuer, app);
    const signedIn = app.cookies();

    app.accept(await auth.signOut(app.request("/auth/sign-out", { method: "POST" })));
    const sameCookiesLater = new AppBrowser(signedIn);
    await pastTheRefreshInterval();

    expect(await sessionOf(auth, sameCookiesLater)).toBeNull();
  });

  it("refuses a callback that isn't registered for the app, rather than redirecting", async () => {
    const { auth, issuer } = fakeIssuerAndClient();
    const authorize = new URL(redirectOf(await auth.signIn(new AppBrowser().request("/auth/sign-in"))));
    authorize.searchParams.set("redirect_uri", "https://evil.example/auth/callback");

    const response = await issuer.fetch(new Request(authorize));

    expect(response.status).toBe(400);
    expect(response.headers.has("Location")).toBe(false);
  });

  it("refuses an app with the wrong client secret", async () => {
    const issuer = createFakeIssuer({ issuer: "https://auth.test", apps: [APP] });
    const auth = createAuthClient({ ...clientOptions(issuer), clientSecret: "not-the-secret-it-was-given-0123456789" });

    await expect(signInToTheApp(auth, issuer, new AppBrowser())).rejects.toMatchObject({ error: "invalid_client" });
  });

  it("serves the same endpoints over HTTP from Node, for Playwright and Vitest's global setup", async () => {
    const running = await startFakeIssuer({ apps: [APP] });
    try {
      const auth = createAuthClient({ issuer: running.issuer, clientId: APP.clientId, clientSecret: APP.clientSecret });
      const app = new AppBrowser();
      const authorize = redirectOf(app.accept(await auth.signIn(app.request("/auth/sign-in"))));
      const toCallback = await fetch(authorize, { redirect: "manual" });
      app.accept(await auth.handleCallback(app.request(redirectOf(toCallback))));
      const discovery = await (await fetch(`${running.issuer}/.well-known/openid-configuration`)).json();

      expect(running.issuer).toMatch(/^http:\/\/localhost:\d+$/);
      expect(discovery).toMatchObject({ issuer: running.issuer, token_endpoint: `${running.issuer}/token` });
      expect((await sessionOf(auth, app))?.email).toBe("test-person@example.com");
    } finally {
      await running.close();
    }
  });
});

function fakeIssuerAndClient(issuerOptions: Partial<FakeIssuerOptions> = {}, clientOverrides = {}) {
  const issuer = createFakeIssuer({ issuer: "https://auth.test", apps: [APP], ...issuerOptions });
  return { issuer, auth: createAuthClient({ ...clientOptions(issuer), ...clientOverrides }) };
}

/** A client whose requests to the auth service go straight to the fake issuer, in-process. */
function clientOptions(issuer: FakeIssuer) {
  return {
    issuer: issuer.issuer,
    clientId: APP.clientId,
    clientSecret: APP.clientSecret,
    fetch: async (input: RequestInfo | URL, init?: RequestInit) => issuer.fetch(new Request(input, init)),
  };
}

/** The whole sign-in, as the person's browser follows it, to the callback's redirect back into the app. */
async function signInToTheApp(
  auth: AuthClient,
  issuer: FakeIssuer,
  app: AppBrowser,
  signInPath = "/auth/sign-in",
  loginHint?: string,
): Promise<Response> {
  const authorize = new URL(redirectOf(app.accept(await auth.signIn(app.request(signInPath)))));
  if (loginHint) authorize.searchParams.set("login_hint", loginHint);
  const toCallback = await issuer.fetch(new Request(authorize));
  return app.accept(await auth.handleCallback(app.request(redirectOf(toCallback))));
}

async function sessionOf(auth: AuthClient, app: AppBrowser) {
  return app.accept(await auth.getSession(app.request("/"))).session;
}

/** The person's browser on the app, keeping the cookies it sets. */
class AppBrowser {
  readonly #cookies: Map<string, string>;

  constructor(cookies: Map<string, string> = new Map()) {
    this.#cookies = new Map(cookies);
  }

  request(pathOrUrl: string, init: RequestInit = {}): Request {
    const cookie = Array.from(this.#cookies, ([name, value]) => `${name}=${value}`).join("; ");
    return new Request(new URL(pathOrUrl, "https://hiking.test"), {
      ...init,
      headers: cookie ? { Cookie: cookie } : {},
    });
  }

  accept<T extends { headers: Headers }>(response: T): T {
    for (const setCookie of response.headers.getSetCookie()) {
      const [name = "", ...value] = (setCookie.split(";")[0] ?? "").split("=");
      if (setCookie.includes("Max-Age=0")) this.#cookies.delete(name);
      else this.#cookies.set(name, value.join("="));
    }
    return response;
  }

  cookies(): Map<string, string> {
    return new Map(this.#cookies);
  }
}

function redirectOf(response: Response): string {
  const location = response.headers.get("Location");
  if (response.status !== 302 || !location) throw new Error(`Expected a redirect, got ${response.status}`);
  return location;
}

async function pastTheRefreshInterval(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 20));
}
