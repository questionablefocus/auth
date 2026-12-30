import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

import { createWorkOSClient } from "~/lib/workos.server";

import { seedWorkOSUser } from "./support/workos-emulator";

const WORKOS_CALLBACK = "https://auth.test/callback/workos";

describe("the WorkOS client against the emulator", () => {
  it("completes a Google sign-in: the authorization URL redirects back with a code that exchanges for the user", async () => {
    const workos = createWorkOSClient(env);
    const ada = await seedWorkOSUser({ email: "ada@example.com", firstName: "Ada", emailVerified: true });
    const pkce = await workos.pkce.generate();

    const authorizationUrl = workos.userManagement.getAuthorizationUrl({
      provider: "GoogleOAuth",
      redirectUri: WORKOS_CALLBACK,
      state: "sign-in-state",
      codeChallenge: pkce.codeChallenge,
      codeChallengeMethod: "S256",
      // Without its sign-in page, the emulator signs in the user this names, standing in for the person at Google.
      loginHint: ada.email,
    });
    const callback = await followRedirectToCallback(authorizationUrl);

    expect(callback.state).toBe("sign-in-state");
    const { user } = await workos.userManagement.authenticateWithCode({
      code: callback.code,
      codeVerifier: pkce.codeVerifier,
    });
    expect(user).toMatchObject({ id: ada.id, email: "ada@example.com", firstName: "Ada", emailVerified: true });
  });

  it("refuses to build a client without an API key or client ID", () => {
    expect(() => createWorkOSClient({ ...env, WORKOS_API_KEY: "" })).toThrow(/WORKOS_API_KEY is missing/);
    expect(() => createWorkOSClient({ ...env, WORKOS_CLIENT_ID: undefined })).toThrow(/WORKOS_CLIENT_ID is missing/);
  });
});

/** Follows WorkOS's redirect to our callback, without loading the callback itself, and reads what WorkOS sent back. */
async function followRedirectToCallback(authorizationUrl: string): Promise<{ code: string; state: string | null }> {
  const response = await fetch(authorizationUrl, { redirect: "manual" });
  const location = response.headers.get("location") ?? "";
  if (response.status !== 302 || !location.startsWith(`${WORKOS_CALLBACK}?`)) {
    throw new Error(`Expected a redirect to ${WORKOS_CALLBACK}, got HTTP ${response.status} to "${location}"`);
  }
  const query = new URL(location).searchParams;
  const code = query.get("code");
  if (!code) throw new Error(`WorkOS redirected back without a code: ${location}`);
  return { code, state: query.get("state") };
}
