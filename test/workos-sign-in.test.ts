import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

import { createWorkOSClient } from "~/lib/workos.server";

import { seedWorkOSUser } from "./support/workos-emulator";

const WORKOS_CALLBACK = "https://auth.test/callback/workos";

describe("signing in with Google through WorkOS", () => {
  it("sends the person to WorkOS, which returns a code that exchanges for their WorkOS user", async () => {
    const workos = createWorkOSClient(env);
    const ada = await seedWorkOSUser({ email: "ada@example.com", firstName: "Ada", emailVerified: true });
    const pkce = await workos.pkce.generate();

    const authorizationUrl = workos.userManagement.getAuthorizationUrl({
      provider: "GoogleOAuth",
      redirectUri: WORKOS_CALLBACK,
      state: "sign-in-state",
      codeChallenge: pkce.codeChallenge,
      codeChallengeMethod: "S256",
    });
    const callback = await followToCallback(authorizationUrl);

    expect(`${callback.origin}${callback.pathname}`).toBe(WORKOS_CALLBACK);
    expect(callback.searchParams.get("state")).toBe("sign-in-state");
    const { user } = await workos.userManagement.authenticateWithCode({
      code: callback.searchParams.get("code") ?? "",
      codeVerifier: pkce.codeVerifier,
    });
    expect(user).toMatchObject({ id: ada.id, email: "ada@example.com", firstName: "Ada", emailVerified: true });
  });

  it("refuses to build a client without an API key or client ID", () => {
    expect(() => createWorkOSClient({ ...env, WORKOS_API_KEY: "" })).toThrow(/WORKOS_API_KEY is missing/);
    expect(() => createWorkOSClient({ ...env, WORKOS_CLIENT_ID: undefined })).toThrow(/WORKOS_CLIENT_ID is missing/);
  });
});

/** Follows WorkOS's redirect to our callback, without loading the callback itself. */
async function followToCallback(authorizationUrl: string): Promise<URL> {
  const response = await fetch(authorizationUrl, { redirect: "manual" });
  const location = response.headers.get("location");
  if (response.status !== 302 || !location) {
    throw new Error(
      `Expected WorkOS to redirect to the callback, got HTTP ${response.status}: ${await response.text()}`,
    );
  }
  return new URL(location);
}
