import type { User } from "@workos-inc/node";

import { hiddenFieldValue, pageText, TEST_ORIGIN, type TestBrowser } from "./browser";

const WORKOS_CALLBACK = `${TEST_ORIGIN}/callback/workos`;

/** The providers on the sign-in page, by the value their "Continue with …" button posts. */
export type SignInProvider = "google" | "microsoft";

/**
 * Opens the sign-in page (at `signInPath`, which may carry an app sign-in) and presses "Continue with …". Returns the
 * service's response (normally a redirect to WorkOS).
 */
export async function pressContinueWith(
  browser: TestBrowser,
  provider: SignInProvider,
  signInPath = "/sign-in",
): Promise<Response> {
  const signInPage = await browser.get(signInPath);
  const csrf = await hiddenFieldValue(signInPage, "csrf");
  return browser.post(signInPath, { csrf, provider });
}

/**
 * Follows the service's redirect to WorkOS, where `user` signs in with the provider, and returns the callback URL
 * WorkOS sends the browser back to. The emulator signs in whoever `login_hint` names, standing in for the person
 * choosing their account at Google or Microsoft.
 */
export async function signInAtWorkOS(redirectToWorkOS: Response, user: User): Promise<string> {
  const authorizationUrl = new URL(requireRedirect(redirectToWorkOS));
  authorizationUrl.searchParams.set("login_hint", user.email);
  const callbackUrl = requireRedirect(await fetch(authorizationUrl, { redirect: "manual" }));
  if (!callbackUrl.startsWith(`${WORKOS_CALLBACK}?`)) throw new Error(`WorkOS sent the browser to ${callbackUrl}`);
  return callbackUrl;
}

/** The whole sign-in, from the sign-in page back to the service's callback. Returns the callback's response. */
export async function signIn(browser: TestBrowser, user: User, provider: SignInProvider = "google") {
  const callbackUrl = await signInAtWorkOS(await pressContinueWith(browser, provider), user);
  return browser.get(callbackUrl);
}

/** Presses "Sign out of all apps" on the account page. Returns the service's response. */
export async function signOut(browser: TestBrowser): Promise<Response> {
  const csrf = await hiddenFieldValue(await browser.get("/"), "csrf");
  return browser.post("/sign-out", { csrf });
}

/** Whether the account page shows the browser signed in. Throws if it shows neither the account nor "Sign in". */
export async function isSignedIn(browser: TestBrowser): Promise<boolean> {
  const accountPage = await browser.get("/");
  if (accountPage.status !== 200) throw new Error(`The account page answered HTTP ${accountPage.status}`);
  const text = await pageText(accountPage);
  if (text.includes("Your account")) return true;
  if (text.includes("Sign in")) return false;
  throw new Error(`The account page shows neither the account nor "Sign in": ${text}`);
}

export function requireRedirect(response: Response): string {
  const location = response.headers.get("Location");
  if (response.status !== 302 || !location) {
    throw new Error(`Expected a redirect, got HTTP ${response.status} to "${location}"`);
  }
  return location;
}
