import { type AuthClientOptions, createAuthClient } from "@questionablefocus/auth-client";
import { exports } from "cloudflare:workers";

import { FAKE_APP } from "./app-sign-in";
import { TEST_ORIGIN } from "./browser";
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
  readonly #cookies = new Map<string, string>();

  request(pathOrUrl: string, init: RequestInit = {}): Request {
    const headers = new Headers(init.headers);
    if (this.#cookies.size > 0) {
      headers.set("Cookie", Array.from(this.#cookies, ([name, value]) => `${name}=${value}`).join("; "));
    }
    return new Request(new URL(pathOrUrl, FAKE_APP_ORIGIN), { ...init, headers });
  }

  /** Keeps the cookies a response sets (or clears), and returns it. */
  accept<T extends Response | { headers: Headers }>(response: T): T {
    for (const setCookie of response.headers.getSetCookie()) {
      const [pair = "", ...attributes] = setCookie.split(";");
      const [name = "", ...value] = pair.trim().split("=");
      if (attributes.some((attribute) => attribute.trim().toLowerCase() === "max-age=0")) this.#cookies.delete(name);
      else this.#cookies.set(name, value.join("="));
    }
    return response;
  }

  cookie(name: string): string | undefined {
    return this.#cookies.get(name);
  }

  setCookie(name: string, value: string): void {
    this.#cookies.set(name, value);
  }
}
