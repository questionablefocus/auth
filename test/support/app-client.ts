import { type AuthClientOptions, createAuthClient } from "@questionablefocus/auth-client";
import { exports } from "cloudflare:workers";

import { FAKE_APP } from "./app-sign-in";
import { TEST_ORIGIN } from "./browser";
import { CookieJar } from "./cookie-jar";
import { FAKE_APP_SECRET } from "./token";

/** The fake app's origin, where its callback is registered in development. */
export const FAKE_APP_ORIGIN = new URL(FAKE_APP.callback).origin;

/** The fake app's server, signing in through this Worker with the shared client (packages/client). */
export function fakeAppAuth(options: Partial<AuthClientOptions> = {}) {
  return createAuthClient({
    issuer: TEST_ORIGIN,
    clientId: FAKE_APP.id,
    clientSecret: FAKE_APP_SECRET,
    fetch: async (input, init) => exports.default.fetch(input, init),
    ...options,
  });
}

/** The person's browser on the fake app: it keeps the cookies the app sets, as TestBrowser does for the auth service. */
export class FakeAppBrowser {
  readonly cookies = new CookieJar();

  constructor(readonly origin = FAKE_APP_ORIGIN) {}

  request(pathOrUrl: string, init: RequestInit = {}): Request {
    const headers = new Headers(init.headers);
    const cookies = this.cookies.header();
    if (cookies) headers.set("Cookie", cookies);
    return new Request(new URL(pathOrUrl, this.origin), { ...init, headers });
  }

  /** Keeps the cookies a response (or a session check) sets or clears, and returns it. */
  accept<T extends { headers: Headers }>(response: T): T {
    this.cookies.accept(response.headers.getSetCookie());
    return response;
  }
}
