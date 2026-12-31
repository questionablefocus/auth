import { type User } from "@workos-inc/node";
import { expect } from "vitest";

// The one place the tests reach into the app: see leaveBrowserAtCheckEmail.
// oxlint-disable-next-line no-restricted-imports
import { stepAfterRefusedSignIn } from "~/lib/workos-sign-in.server";

import { hiddenFieldValue, TEST_ORIGIN, type TestBrowser } from "./browser";
import type { SignInProvider } from "./sign-in";
import { emailVerificationRequiredFor, seedWorkOSUser } from "./workos-emulator";

/**
 * Leaves `browser` at "Check your email", as if WorkOS had answered its sign-in with `email_verification_required`.
 * Returns the person and the code WorkOS emailed them.
 *
 * In production that answer comes from `authenticateWithCode` at /callback/workos. The emulator only gives it to
 * password sign-ins (never to the code exchange, even for an unverified user), so this takes the emulator's real
 * answer to one and hands it to the step the callback takes (which records the paused sign-in and sets its cookie).
 * Only the callback's `catch` around the exchange isn't run. A proxy in front of the emulator, answering the code
 * exchange with a password sign-in's refusal, could avoid this import, but it would rewrite WorkOS's answers.
 * `appSignInUrl` is the /authorize link the sign-in started from, if it started from an app.
 */
export async function leaveBrowserAtCheckEmail(
  browser: TestBrowser,
  provider: SignInProvider = "microsoft",
  appSignInUrl?: string,
): Promise<{ user: User; code: string }> {
  const password = crypto.randomUUID();
  const user = await seedWorkOSUser({ email: "katherine@example.com", firstName: "Katherine", password });
  const { refusal, code } = await emailVerificationRequiredFor(user.email, password);

  const step = await stepAfterRefusedSignIn(
    refusal,
    {
      provider,
      codeVerifier: "not used",
      appSignInQuery: appSignInUrl ? new URL(appSignInUrl, TEST_ORIGIN).search.slice(1) : null,
    },
    [],
  );

  expect(step).toMatchObject({ redirectTo: "/check-email" });
  browser.acceptCookies(step.cookies);
  return { user, code };
}

/** Submits `code` on "Check your email", as the person typing it would. */
export async function submitEmailedCode(browser: TestBrowser, code: string): Promise<Response> {
  const csrf = await hiddenFieldValue(await browser.get("/check-email"), "csrf");
  return browser.post("/check-email", { csrf, code });
}

/** A well-formed code that isn't `code`. */
export function wrongCodeFor(code: string): string {
  return code === "000000" ? "111111" : "000000";
}

/** Submits wrong codes until WorkOS won't take any more (three tries), so even the right code is then refused. */
export async function useUpWorkOSTries(browser: TestBrowser, code: string): Promise<void> {
  for (let attempt = 0; attempt < 3; attempt++) {
    // oxlint-disable-next-line no-await-in-loop -- each try follows the last, as a person's would
    await submitEmailedCode(browser, wrongCodeFor(code));
  }
}
