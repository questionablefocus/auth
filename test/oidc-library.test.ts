import { exports } from "cloudflare:workers";
import * as oauth from "oauth4webapi";
import { describe, expect, it } from "vitest";

import { FAKE_APP, press } from "./support/app-sign-in";
import { TEST_ORIGIN, TestBrowser } from "./support/browser";
import { requireRedirect, signIn } from "./support/sign-in";
import { FAKE_APP_SECRET } from "./support/token";
import { seedWorkOSUser } from "./support/workos-emulator";

/** oauth4webapi's requests go to the Worker, as they would over the network. */
const throughTheWorker = {
  [oauth.customFetch]: (async (input, init) => exports.default.fetch(input, init)) as typeof fetch,
};

describe("a standard OIDC client library (oauth4webapi, which openid-client and Auth.js build on)", () => {
  it("discovers the service, signs a person in with PKCE, reads /userinfo, refreshes and signs out", async () => {
    const ada = await seedWorkOSUser({
      email: "ada@example.com",
      firstName: "Ada",
      lastName: "Lovelace",
      emailVerified: true,
    });
    const browser = new TestBrowser();
    await signIn(browser, ada);
    const issuer = new URL(TEST_ORIGIN);
    const server = await oauth.processDiscoveryResponse(issuer, await oauth.discoveryRequest(issuer, throughTheWorker));
    const client: oauth.Client = { client_id: FAKE_APP.id };
    const codeVerifier = oauth.generateRandomCodeVerifier();
    const state = oauth.generateRandomState();
    const nonce = oauth.generateRandomNonce();
    const authorizationUrl = new URL(server.authorization_endpoint ?? "");
    authorizationUrl.search = new URLSearchParams({
      client_id: client.client_id,
      redirect_uri: FAKE_APP.callback,
      response_type: "code",
      scope: "openid email profile",
      state,
      nonce,
      code_challenge: await oauth.calculatePKCECodeChallenge(codeVerifier),
      code_challenge_method: "S256",
    }).toString();

    const callback = new URL(requireRedirect(await press(browser, authorizationUrl.href, "continue")));
    const callbackParameters = oauth.validateAuthResponse(server, client, callback, state);
    const tokens = await oauth.processAuthorizationCodeResponse(
      server,
      client,
      await oauth.authorizationCodeGrantRequest(
        server,
        client,
        oauth.ClientSecretBasic(FAKE_APP_SECRET),
        callbackParameters,
        FAKE_APP.callback,
        codeVerifier,
        throughTheWorker,
      ),
      { expectedNonce: nonce, requireIdToken: true },
    );
    const idTokenClaims = oauth.getValidatedIdTokenClaims(tokens);
    const userInfo = await oauth.processUserInfoResponse(
      server,
      client,
      idTokenClaims?.sub ?? "",
      await oauth.userInfoRequest(server, client, tokens.access_token, throughTheWorker),
    );

    const clientAuthentication = oauth.ClientSecretBasic(FAKE_APP_SECRET);
    const refreshed = await oauth.processRefreshTokenResponse(
      server,
      client,
      await oauth.refreshTokenGrantRequest(
        server,
        client,
        clientAuthentication,
        tokens.refresh_token ?? "",
        throughTheWorker,
      ),
    );
    await oauth.processRevocationResponse(
      await oauth.revocationRequest(
        server,
        client,
        clientAuthentication,
        refreshed.refresh_token ?? "",
        throughTheWorker,
      ),
    );
    const afterSignOut = oauth.refreshTokenGrantRequest(
      server,
      client,
      clientAuthentication,
      refreshed.refresh_token ?? "",
      throughTheWorker,
    );

    expect(idTokenClaims).toMatchObject({ iss: TEST_ORIGIN, aud: FAKE_APP.id, email: ada.email, nonce });
    expect(userInfo).toMatchObject({ sub: idTokenClaims?.sub, email: ada.email, name: "Ada Lovelace" });
    expect(oauth.getValidatedIdTokenClaims(refreshed)).toMatchObject({ sub: idTokenClaims?.sub, email: ada.email });
    await expect(oauth.processRefreshTokenResponse(server, client, await afterSignOut)).rejects.toMatchObject({
      error: "invalid_grant",
    });
  });
});
