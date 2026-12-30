import { type User } from "@workos-inc/node";
import { env } from "cloudflare:workers";
import { expect } from "vitest";

import type { SignInProvider } from "~/lib/sign-in-providers";
import { stepAfterRefusedSignIn } from "~/lib/workos-sign-in.server";
import { createWorkOSClient } from "~/lib/workos.server";

import type { TestBrowser } from "./browser";
import { seedWorkOSUser } from "./workos-emulator";

/**
 * Leaves `browser` at "Check your email", as if WorkOS had answered its sign-in with `email_verification_required`.
 * Returns the person and the code WorkOS emailed them.
 *
 * In production that answer comes from `authenticateWithCode` at /callback/workos. The emulator only gives it to
 * password sign-ins, so this takes the emulator's real answer to one and hands it to the step the callback takes
 * (which records the paused sign-in and sets its cookie). Only the callback's `catch` around the exchange isn't run.
 * `appSignInUrl` is the /authorize link the sign-in started from, if it started from an app.
 */
export async function leaveBrowserAtCheckEmail(
  browser: TestBrowser,
  provider: SignInProvider = "microsoft",
  appSignInUrl?: string,
): Promise<{ user: User; code: string }> {
  const workos = createWorkOSClient(env).userManagement;
  const password = crypto.randomUUID();
  const user = await seedWorkOSUser({ email: "katherine@example.com", firstName: "Katherine", password });
  const emailVerificationRequired = await workos.authenticateWithPassword({ email: user.email, password }).then(
    () => {
      throw new Error("The emulator signed in an unverified user without emailing a code");
    },
    (error: unknown) => error,
  );

  const step = await stepAfterRefusedSignIn(
    emailVerificationRequired,
    { provider, codeVerifier: "not used", authorizeRequest: appSignInUrl ? pausedAppSignIn(appSignInUrl) : null },
    [],
  );

  expect(step).toMatchObject({ redirectTo: "/check-email" });
  browser.acceptCookies(step.cookies);
  return { user, code: await codeEmailedTo(emailVerificationRequired) };
}

/** How `pending_sign_ins.authorize_request` holds an app sign-in: its /authorize parameters. */
function pausedAppSignIn(appSignInUrl: string): string {
  return JSON.stringify(Object.fromEntries(new URL(appSignInUrl, "https://auth.test").searchParams));
}

async function codeEmailedTo(emailVerificationRequired: unknown): Promise<string> {
  const { rawData } = emailVerificationRequired as { rawData: { email_verification_id: string } };
  return (await createWorkOSClient(env).userManagement.getEmailVerification(rawData.email_verification_id)).code;
}
