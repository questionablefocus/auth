import { type AuthClient, type AuthClientOptions, createAuthClient } from "@questionablefocus/auth-client";
import { createFakeIssuer, type FakeIssuer, type FakeIssuerOptions } from "@questionablefocus/auth-client/testing";

import { FakeAppBrowser } from "./app-client";
import { CookieJar } from "./cookie-jar";
import { FAKE_ISSUER_APP } from "./fake-issuer-app";
import { requireRedirect } from "./sign-in";

/** The origin of the app the fake issuer knows, where its callback is registered. */
export const APP_ORIGIN = new URL(FAKE_ISSUER_APP.redirectUris[0] ?? "").origin;

/** A fake issuer in this test, and the app's client signing in through it in-process. */
export function fakeIssuerAndClient(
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
export class Person {
  readonly app = new FakeAppBrowser(APP_ORIGIN);
  readonly #issuerCookies = new CookieJar();

  constructor(
    readonly issuer: FakeIssuer,
    readonly loginHint?: string,
  ) {}

  /** Signs in to the app from `signInPath`; returns the callback's redirect back into the app. */
  async signsInTo(auth: AuthClient, signInPath = "/auth/sign-in"): Promise<Response> {
    const { response } = await auth.handleCallback(await this.reachesTheCallback(auth, signInPath));
    return this.app.accept(response);
  }

  /** Starts signing in to the app from `signInPath` and follows the fake issuer back: the request to the callback. */
  async reachesTheCallback(auth: AuthClient, signInPath = "/auth/sign-in"): Promise<Request> {
    const authorize = new URL(requireRedirect(this.app.accept(await auth.signIn(this.app.request(signInPath)))));
    if (this.loginHint) authorize.searchParams.set("login_hint", this.loginHint);
    const toCallback = await this.visitsTheIssuer(authorize.href);
    return this.app.request(requireRedirect(toCallback));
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
