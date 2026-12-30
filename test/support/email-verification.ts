import { AuthenticationException, type User } from "@workos-inc/node";
import { env } from "cloudflare:workers";

import { newToken, sha256Hex } from "~/lib/tokens.server";
import { createWorkOSClient } from "~/lib/workos.server";

import type { TestBrowser } from "./browser";
import { seedWorkOSUser } from "./workos-emulator";

/**
 * Leaves `browser` at the "Check your email" step, with a real pending authentication token and emailed code from
 * the WorkOS emulator.
 *
 * In production, `authenticateWithCode` at /callback/workos answers `email_verification_required` and the service
 * pauses the sign-in itself. The emulator never answers that to a social sign-in (only to a password one), so this
 * gets the token from the emulator's password gate and records the paused sign-in in D1 as the callback would.
 */
export async function pauseSignInForEmailVerification(browser: TestBrowser): Promise<{ user: User; code: string }> {
  const workos = createWorkOSClient(env).userManagement;
  const password = crypto.randomUUID();
  const user = await seedWorkOSUser({ email: "katherine@example.com", firstName: "Katherine", password });
  const gate = await workos.authenticateWithPassword({ email: user.email, password }).then(
    () => {
      throw new Error("The emulator signed in an unverified user without asking for a code");
    },
    (error: unknown) => {
      if (!(error instanceof AuthenticationException) || error.code !== "email_verification_required") throw error;
      return error;
    },
  );
  const { code } = await workos.getEmailVerification(String(gate.rawData.email_verification_id));
  await recordPausedSignIn(browser, {
    pendingAuthenticationToken: gate.pendingAuthenticationToken ?? "",
    email: user.email,
  });
  return { user, code };
}

async function recordPausedSignIn(browser: TestBrowser, paused: { pendingAuthenticationToken: string; email: string }) {
  const token = newToken();
  const now = new Date();
  await env.CORE_DB.prepare(
    `INSERT INTO pending_email_verifications (id, token_hash, pending_authentication_token, email, created_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      crypto.randomUUID(),
      await sha256Hex(token),
      paused.pendingAuthenticationToken,
      paused.email,
      now.toISOString(),
      new Date(now.getTime() + 10 * 60 * 1000).toISOString(),
    )
    .run();
  browser.setCookie("__Host-qf_sign_in", token);
}
