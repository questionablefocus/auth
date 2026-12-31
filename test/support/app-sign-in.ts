import type { User } from "@workos-inc/node";

import { hiddenFieldValue, type TestBrowser } from "./browser";
import { workerSetting } from "./env";
import { pressContinueWith, requireRedirect, type SignInProvider, signInAtWorkOS } from "./sign-in";

/** The fake app the tests sign in to, registered in development only (app/apps.ts), running on localhost. */
export const FAKE_APP = { id: "fake-app", callback: "http://localhost:8788/auth/callback" } as const;

/** The fake app's client secret, as vitest.config.ts gives it to the Worker. */
export const FAKE_APP_SECRET = workerSetting("FAKE_APP_CLIENT_SECRET");

/** The invite-only fake app (app/apps.ts), which shares the fake app's client secret. */
export const INVITE_ONLY_APP = { id: "fake-invite-only-app", secret: FAKE_APP_SECRET } as const;

/** A link to /authorize, as an app makes one, and the secrets the app keeps to itself until the callback. */
export interface AppSignInLink {
  url: string;
  state: string;
  nonce: string;
  codeVerifier: string;
}

/**
 * The /authorize link the fake app makes to send a person to sign in: its client ID and callback, a fresh `state`,
 * `nonce` and PKCE pair. `parameters` replace or (as null) remove any of them.
 */
export async function appSignInLink(parameters: Record<string, string | null> = {}): Promise<AppSignInLink> {
  const state = crypto.randomUUID();
  const nonce = crypto.randomUUID();
  const codeVerifier = base64Url(crypto.getRandomValues(new Uint8Array(32)));
  const codeChallenge = base64Url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(codeVerifier)));
  const query = new URLSearchParams();
  const allParameters = {
    client_id: FAKE_APP.id,
    redirect_uri: FAKE_APP.callback,
    response_type: "code",
    scope: "openid email profile",
    state,
    nonce,
    code_challenge: codeChallenge,
    code_challenge_method: "S256",
    ...parameters,
  };
  for (const [name, value] of Object.entries(allParameters)) if (value !== null) query.set(name, value);
  return { url: `/authorize?${query}`, state, nonce, codeVerifier };
}

/**
 * A signed-out person follows an app's link: /authorize sends them to sign in, and they sign in as `user`. Returns
 * the response to WorkOS's callback (normally a redirect back to /authorize).
 */
export async function signInFromApp(browser: TestBrowser, link: AppSignInLink, user: User): Promise<Response> {
  return signInOnPage(browser, requireRedirect(await browser.get(link.url)), user);
}

/** Signs in as `user` from the sign-in page at `signInPath`. Returns the response to WorkOS's callback. */
export async function signInOnPage(
  browser: TestBrowser,
  signInPath: string,
  user: User,
  provider: SignInProvider = "google",
): Promise<Response> {
  const callbackUrl = await signInAtWorkOS(await pressContinueWith(browser, provider, signInPath), user);
  return browser.get(callbackUrl);
}

/**
 * A signed-in person follows an app's link to /authorize and continues to the app: straight back for an account that's
 * used the app, or by pressing Continue. Returns the redirect to the app's callback.
 */
export async function continueToApp(browser: TestBrowser, authorizeUrl: string): Promise<Response> {
  const authorizePage = await browser.get(authorizeUrl);
  return authorizePage.status === 302 ? authorizePage : press(browser, authorizeUrl, "continue", authorizePage);
}

/** Presses "Continue" or "Not you?" on the "Continue to <app> as …" page at `authorizeUrl`, opening it unless given. */
export async function press(
  browser: TestBrowser,
  authorizeUrl: string,
  intent: "continue" | "not-you",
  authorizePage?: Response,
) {
  const csrf = await hiddenFieldValue(authorizePage ?? (await browser.get(authorizeUrl)), "csrf");
  return browser.post(authorizeUrl, { csrf, intent });
}

/** The app's callback a response redirects to, with the `code`, `state` or `error` it carries. */
export function appCallback(response: Response): { callback: string; parameters: URLSearchParams } {
  const url = new URL(requireRedirect(response));
  return { callback: `${url.origin}${url.pathname}`, parameters: url.searchParams };
}

function base64Url(bytes: ArrayBuffer | Uint8Array): string {
  return btoa(String.fromCharCode(...new Uint8Array(bytes)))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}
