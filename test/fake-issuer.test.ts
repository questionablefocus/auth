import { type AuthClient, type AuthClientOptions, createAuthClient } from "@questionablefocus/auth-client";
import { createFakeIssuer, type FakeIssuer, type FakeIssuerOptions } from "@questionablefocus/auth-client/testing";
import { exports } from "cloudflare:workers";
import { describe, expect, inject, it } from "vitest";

import { FakeAppBrowser } from "./support/app-client";
import { TEST_ORIGIN } from "./support/browser";
import { CookieJar } from "./support/cookie-jar";
import { FAKE_ISSUER_APP } from "./support/fake-issuer-app";
import { requireRedirect } from "./support/sign-in";

const APP_ORIGIN = new URL(FAKE_ISSUER_APP.redirectUris[0] ?? "").origin;
const ULID_SHAPED = /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/;
/** Long enough for any session to be due a check with the fake issuer. */
const PAST_THE_REFRESH_INTERVAL_MS = 20;

describe("the testing kit's fake issuer, with the client", () => {
  it("signs the test person in and brings them back to the page they started from", async () => {
    const { auth, issuer } = fakeIssuerAndClient();
    const person = new Person(issuer);

    const backInTheApp = await person.signsInTo(auth, "/auth/sign-in?return_to=%2Fplans");
    const { session } = await auth.getSession(person.app.request("/plans"));

    expect(requireRedirect(backInTheApp)).toBe("/plans");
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
    const [ada, adaAgain, grace] = [new Person(issuer), new Person(issuer), new Person(issuer, "grace@example.com")];
    await Promise.all([ada, adaAgain, grace].map(async (person) => person.signsInTo(auth)));

    const [adaSession, adaAgainSession, graceSession] = await Promise.all(
      [ada, adaAgain, grace].map(async (person) => person.session(auth)),
    );

    expect([adaSession?.name, adaSession?.email, graceSession?.email]).toEqual([
      "Ada Lovelace",
      "ada@example.com",
      "grace@example.com",
    ]);
    expect(adaAgainSession?.accountId).toBe(adaSession?.accountId);
    expect(graceSession?.accountId).toMatch(ULID_SHAPED);
    expect(graceSession?.accountId).not.toBe(adaSession?.accountId);
  });

  it("keeps the person signed in through refreshes, until everyone is signed out", async () => {
    const { auth, issuer } = fakeIssuerAndClient({}, { refreshAfterSeconds: 0.001 });
    const person = new Person(issuer);
    await person.signsInTo(auth);
    await pastTheRefreshInterval();
    const refreshed = await person.session(auth);

    issuer.signOutEverywhere();
    await pastTheRefreshInterval();

    expect(refreshed?.email).toBe("test-person@example.com");
    expect(await person.session(auth)).toBeNull();
  });

  it("signs only this browser out of all apps when the client signs out of all apps, and goes back", async () => {
    const { auth, issuer } = fakeIssuerAndClient({}, { refreshAfterSeconds: 0.001 });
    const [signingOut, inAnotherTest] = [new Person(issuer), new Person(issuer)];
    await signingOut.signsInTo(auth);
    await inAnotherTest.signsInTo(auth);

    const signOutOfTheApp = await auth.signOutOfAllApps(
      signingOut.app.request("/auth/sign-out-of-all-apps", { method: "POST" }),
    );
    const signOut = await signingOut.visitsTheIssuer(requireRedirect(signOutOfTheApp));
    await pastTheRefreshInterval();

    expect(requireRedirect(signOut)).toBe(`${APP_ORIGIN}/`);
    expect(await signingOut.session(auth)).toBeNull();
    expect(await inAnotherTest.session(auth)).not.toBeNull();
  });

  it("revokes the whole session when the person signs out of the app, older tokens included", async () => {
    const { auth, issuer } = fakeIssuerAndClient({}, { refreshAfterSeconds: 0.001 });
    const person = new Person(issuer);
    await person.signsInTo(auth);
    const beforeTheRefresh = person.app.cookies.get("__Host-an-app_session") ?? "";
    await pastTheRefreshInterval();
    await person.session(auth);

    await auth.signOut(person.app.request("/auth/sign-out", { method: "POST" }));
    person.app.cookies.set("__Host-an-app_session", beforeTheRefresh);
    await pastTheRefreshInterval();

    expect(await person.session(auth)).toBeNull();
  });

  it("refuses a callback that isn't registered for the app, rather than redirecting", async () => {
    const { auth, issuer } = fakeIssuerAndClient();
    const authorize = new URL(
      requireRedirect(await auth.signIn(new FakeAppBrowser(APP_ORIGIN).request("/auth/sign-in"))),
    );
    authorize.searchParams.set("redirect_uri", "https://evil.example/auth/callback");

    const response = await issuer.fetch(new Request(authorize));

    expect(response.status).toBe(400);
    expect(response.headers.has("Location")).toBe(false);
  });

  it.each([
    ["the wrong client secret", `Basic ${btoa(`${FAKE_ISSUER_APP.clientId}:not-the-secret`)}`],
    ["malformed Basic credentials", "Basic a"],
  ])("refuses an app with %s", async (_, authorization) => {
    const { issuer } = fakeIssuerAndClient();

    const response = await issuer.fetch(
      new Request(`${issuer.issuer}/token`, {
        method: "POST",
        headers: { Authorization: authorization },
        body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: "anything" }),
      }),
    );

    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: "invalid_client" });
  });

  it("won't run anywhere but localhost or a test domain", () => {
    expect(() => createFakeIssuer({ issuer: "https://auth.questionablefocus.com", apps: [FAKE_ISSUER_APP] })).toThrow(
      /only runs on localhost or a test domain/,
    );
  });

  it("serves its endpoints at the same paths as the auth service", async () => {
    const { issuer } = fakeIssuerAndClient();
    const fakeDiscovery = await issuer.fetch(new Request(`${issuer.issuer}/.well-known/openid-configuration`));
    const realDiscovery = await exports.default.fetch(`${TEST_ORIGIN}/.well-known/openid-configuration`);
    const theirs = (await fakeDiscovery.json()) as Record<string, unknown>;
    const ours = (await realDiscovery.json()) as Record<string, unknown>;

    const { userinfo_endpoint: _onlyTheAuthService, ...authServicePaths } = endpointPaths(ours, TEST_ORIGIN);

    expect(endpointPaths(theirs, issuer.issuer)).toEqual(authServicePaths);
  });

  it("signs the test person in to an app in workerd over HTTP, started in Node by a global setup", async () => {
    const auth = createAuthClient({ issuer: inject("fakeIssuerUrl"), ...FAKE_ISSUER_APP });
    const app = new FakeAppBrowser(APP_ORIGIN);

    const authorize = new URL(
      requireRedirect(app.accept(await auth.signIn(app.request("/auth/sign-in?return_to=%2Fplans")))),
    );
    authorize.searchParams.set("login_hint", "lin@example.com");
    const toCallback = await fetch(authorize, { redirect: "manual" });
    const backInTheApp = app.accept((await auth.handleCallback(app.request(requireRedirect(toCallback)))).response);
    const { session } = await auth.getSession(app.request("/plans"));

    expect(requireRedirect(backInTheApp)).toBe("/plans");
    expect(session?.email).toBe("lin@example.com");
  });
});

function fakeIssuerAndClient(
  issuerOptions: Partial<FakeIssuerOptions> = {},
  clientOptions: Partial<AuthClientOptions> = {},
) {
  const issuer = createFakeIssuer({ issuer: "https://auth.test", apps: [FAKE_ISSUER_APP], ...issuerOptions });
  const auth = createAuthClient({
    issuer: issuer.issuer,
    clientId: FAKE_ISSUER_APP.clientId,
    clientSecret: FAKE_ISSUER_APP.clientSecret,
    // In-process: the client's requests go straight to the fake issuer.
    fetch: async (input, init) => issuer.fetch(new Request(input, init)),
    ...clientOptions,
  });
  return { issuer, auth };
}

/** One person's browser: its cookies for the app, and for the fake issuer, which it follows redirects to. */
class Person {
  readonly app = new FakeAppBrowser(APP_ORIGIN);
  readonly #issuerCookies = new CookieJar();

  constructor(
    readonly issuer: FakeIssuer,
    readonly loginHint?: string,
  ) {}

  /** Signs in to the app from `signInPath`; returns the callback's redirect back into the app. */
  async signsInTo(auth: AuthClient, signInPath = "/auth/sign-in"): Promise<Response> {
    const authorize = new URL(requireRedirect(this.app.accept(await auth.signIn(this.app.request(signInPath)))));
    if (this.loginHint) authorize.searchParams.set("login_hint", this.loginHint);
    const toCallback = await this.visitsTheIssuer(authorize.href);
    return this.app.accept((await auth.handleCallback(this.app.request(requireRedirect(toCallback)))).response);
  }

  async visitsTheIssuer(url: string): Promise<Response> {
    const cookies = this.#issuerCookies.header();
    const response = await this.issuer.fetch(new Request(url, { headers: cookies ? { Cookie: cookies } : {} }));
    this.#issuerCookies.accept(response.headers.getSetCookie());
    return response;
  }

  async session(auth: AuthClient) {
    return this.app.accept(await auth.getSession(this.app.request("/"))).session;
  }
}

/** A discovery document's endpoints, as paths on its origin. */
function endpointPaths(discovery: Record<string, unknown>, origin: string): Record<string, string> {
  return Object.fromEntries(
    Object.entries(discovery)
      .filter(([name]) => name.endsWith("_endpoint") || name === "jwks_uri")
      .map(([name, url]) => [name, String(url).replace(origin, "")]),
  );
}

async function pastTheRefreshInterval(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, PAST_THE_REFRESH_INTERVAL_MS));
}
