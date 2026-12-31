import type { User } from "@workos-inc/node";
import { env, exports } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";

import { appCallback, appSignInLink, continueToApp, FAKE_APP } from "./support/app-sign-in";
import { TEST_ORIGIN, TestBrowser, hiddenFieldValue } from "./support/browser";
import { signIn } from "./support/sign-in";
import {
  codeForFakeApp,
  FAKE_APP_SECRET,
  grantInviteOnlyAccess,
  INVITE_ONLY_APP,
  postToToken,
  revokeInviteOnlyAccess,
  tokenRequestFields,
  type TokenResponse,
  tokensForInviteOnlyApp,
  verifiedIdToken,
} from "./support/token";
import { seedWorkOSUser } from "./support/workos-emulator";

/** The Worker reads `env` on every request, so changing it here changes what the Worker sees. */
const workerEnv: { APP_ENVIRONMENT: string; FAKE_APP_CLIENT_SECRET: string; ID_TOKEN_SIGNING_KEYS: string } = env;
const { APP_ENVIRONMENT, FAKE_APP_CLIENT_SECRET, ID_TOKEN_SIGNING_KEYS } = workerEnv;
const SETTINGS = { APP_ENVIRONMENT, FAKE_APP_CLIENT_SECRET, ID_TOKEN_SIGNING_KEYS };

afterEach(() => {
  vi.useRealTimers();
  Object.assign(workerEnv, SETTINGS);
});

describe("exchanging a code at /token", () => {
  it("returns an ID token for the account that signed in, which verifies against the published keys", async () => {
    const ada = await seedWorkOSUser({
      email: "ada@example.com",
      firstName: "Ada",
      lastName: "Lovelace",
      emailVerified: true,
    });
    const { code, link } = await codeForFakeApp(ada);

    const response = await postToToken(tokenRequestFields(code, link));

    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    const body = await response.json<TokenResponse>();
    expect(body).toMatchObject({ token_type: "Bearer", expires_in: 300, access_token: expect.any(String) });
    const { claims, header } = await verifiedIdToken(body.id_token);
    expect(header).toMatchObject({ alg: "ES256", kid: "test-2026-12-a" });
    expect(claims).toMatchObject({
      iss: TEST_ORIGIN,
      aud: FAKE_APP.id,
      nonce: link.nonce,
      email: ada.email,
      email_verified: true,
      name: "Ada Lovelace",
    });
    expect(claims.sub).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
    expect(claims).not.toHaveProperty("picture");
    expect((claims.exp ?? 0) - (claims.iat ?? 0)).toBe(300);
  });

  it("gives the same account ID every time the person signs in to the app", async () => {
    const ada = await seedWorkOSUser({ email: "ada@example.com" });
    const first = await codeForFakeApp(ada);
    const second = await codeForFakeApp(ada);

    const subjects = await Promise.all(
      [first, second].map(async ({ code, link }) => {
        const { id_token } = await (await postToToken(tokenRequestFields(code, link))).json<TokenResponse>();
        return (await verifiedIdToken(id_token)).claims.sub;
      }),
    );

    expect(subjects[0]).toBe(subjects[1]);
  });

  it("accepts the client secret in the form (client_secret_post)", async () => {
    const { code, link } = await codeForFakeApp(await seedWorkOSUser({ email: "ada@example.com" }));

    const response = await postToToken(
      tokenRequestFields(code, link, { client_id: FAKE_APP.id, client_secret: FAKE_APP_SECRET }),
      null,
    );

    expect(response.status).toBe(200);
  });

  it("leaves nonce out of the ID token when the app didn't send one", async () => {
    const { code, link } = await codeForFakeApp(await seedWorkOSUser({ email: "ada@example.com" }), { nonce: null });

    const { id_token } = await (await postToToken(tokenRequestFields(code, link))).json<TokenResponse>();

    expect((await verifiedIdToken(id_token)).claims).not.toHaveProperty("nonce");
  });
});

describe("a code", () => {
  it("works once: a replay is refused", async () => {
    const { code, link } = await codeForFakeApp(await seedWorkOSUser({ email: "ada@example.com" }));
    await postToToken(tokenRequestFields(code, link));

    const replay = await postToToken(tokenRequestFields(code, link));

    await expectRefused(replay, 400, "invalid_grant");
  });

  it("expires after 60 seconds", async () => {
    const { code, link } = await codeForFakeApp(await seedWorkOSUser({ email: "ada@example.com" }));
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 60 * 1000 + 1 });

    await expectRefused(await postToToken(tokenRequestFields(code, link)), 400, "invalid_grant");
  });

  it.each([
    ["another app", {}, { id: "fake-invite-only-app", secret: FAKE_APP_SECRET }],
    ["another callback", { redirect_uri: "http://localhost:9999/auth/callback" }, undefined],
    ["another PKCE verifier", { code_verifier: "a".repeat(43) }, undefined],
  ])("is refused when redeemed with %s", async (_, fields, client) => {
    const { code, link } = await codeForFakeApp(await seedWorkOSUser({ email: "ada@example.com" }));

    await expectRefused(await postToToken(tokenRequestFields(code, link, fields), client), 400, "invalid_grant");
  });

  it("is refused once the person has signed out of the auth service", async () => {
    const { code, link, browser } = await codeForFakeApp(await seedWorkOSUser({ email: "ada@example.com" }));
    await browser.post("/sign-out", { csrf: await hiddenFieldValue(await browser.get("/"), "csrf") });

    await expectRefused(await postToToken(tokenRequestFields(code, link)), 400, "invalid_grant");
  });

  it("is refused when invite-only access is revoked before the code is redeemed", async () => {
    const ada = await seedWorkOSUser({ email: "ada@example.com" });
    const browser = new TestBrowser();
    await signIn(browser, ada);
    await grantInviteOnlyAccess(ada);
    const link = await appSignInLink({ client_id: INVITE_ONLY_APP.id });
    const code = appCallback(await continueToApp(browser, link.url)).parameters.get("code") ?? "";
    await revokeInviteOnlyAccess(ada);

    await expectRefused(await postToToken(tokenRequestFields(code, link), INVITE_ONLY_APP), 400, "invalid_grant");
  });
});

describe("client authentication at /token", () => {
  it.each([
    ["a wrong secret", { id: FAKE_APP.id, secret: "not-the-secret" }],
    ["an unknown client", { id: "not-an-app", secret: FAKE_APP_SECRET }],
    ["no credentials", null],
  ])("refuses %s, without using up the code", async (_, client) => {
    const { code, link } = await codeForFakeApp(await seedWorkOSUser({ email: "ada@example.com" }));

    const refused = await postToToken(tokenRequestFields(code, link), client);

    await expectRefused(refused, 401, "invalid_client");
    expect(refused.headers.get("WWW-Authenticate")).toContain("Basic");
    expect((await postToToken(tokenRequestFields(code, link))).status).toBe(200);
  });

  it("refuses a client that authenticates two ways at once", async () => {
    const { code, link } = await codeForFakeApp(await seedWorkOSUser({ email: "ada@example.com" }));

    const refused = await postToToken(tokenRequestFields(code, link, { client_secret: FAKE_APP_SECRET }));

    await expectRefused(refused, 400, "invalid_request");
  });

  it("refuses HTTP Basic for one client with another named in the form", async () => {
    const { code, link } = await codeForFakeApp(await seedWorkOSUser({ email: "ada@example.com" }));

    const refused = await postToToken(tokenRequestFields(code, link, { client_id: "fake-invite-only-app" }));

    await expectRefused(refused, 400, "invalid_request");
  });

  it("does not fall back to client_secret_post when the Authorization header isn't HTTP Basic", async () => {
    const { code, link } = await codeForFakeApp(await seedWorkOSUser({ email: "ada@example.com" }));

    const refused = await exports.default.fetch(`${TEST_ORIGIN}/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Authorization: "Bearer nope" },
      body: new URLSearchParams(
        tokenRequestFields(code, link, { client_id: FAKE_APP.id, client_secret: FAKE_APP_SECRET }),
      ),
    });

    await expectRefused(refused, 400, "invalid_request");
  });

  it("refuses malformed HTTP Basic credentials as an unknown client", async () => {
    const { code, link } = await codeForFakeApp(await seedWorkOSUser({ email: "ada@example.com" }));

    const refused = await exports.default.fetch(`${TEST_ORIGIN}/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Authorization: "Basic !!!" },
      body: new URLSearchParams(tokenRequestFields(code, link, { client_id: FAKE_APP.id })),
    });

    await expectRefused(refused, 401, "invalid_client");
  });

  it("accepts HTTP Basic with several spaces after the scheme and a differently cased Content-Type", async () => {
    const { code, link } = await codeForFakeApp(await seedWorkOSUser({ email: "ada@example.com" }));

    const response = await exports.default.fetch(`${TEST_ORIGIN}/token`, {
      method: "POST",
      headers: {
        "Content-Type": "APPLICATION/X-WWW-FORM-URLENCODED; charset=UTF-8",
        Authorization: `Basic   ${btoa(`${FAKE_APP.id}:${FAKE_APP_SECRET}`)}`,
      },
      body: new URLSearchParams(tokenRequestFields(code, link)),
    });

    expect(response.status).toBe(200);
  });

  it("knows no fake app in production", async () => {
    const { code, link } = await codeForFakeApp(await seedWorkOSUser({ email: "ada@example.com" }));
    Object.assign(workerEnv, { APP_ENVIRONMENT: "production" });

    await expectRefused(await postToToken(tokenRequestFields(code, link)), 401, "invalid_client");
  });

  it("fails closed for an app whose client secret isn't set, keeping the code for when it is", async () => {
    const { code, link } = await codeForFakeApp(await seedWorkOSUser({ email: "ada@example.com" }));
    Object.assign(workerEnv, { FAKE_APP_CLIENT_SECRET: "" });

    const refused = await postToToken(tokenRequestFields(code, link));
    Object.assign(workerEnv, SETTINGS);

    await expectRefused(refused, 503, "server_error");
    expect((await postToToken(tokenRequestFields(code, link))).status).toBe(200);
  });
});

describe("requests /token refuses", () => {
  it.each([
    ["no grant type", { grant_type: null }, "invalid_request"],
    ["an empty grant type", { grant_type: "" }, "invalid_request"],
    ["another grant type", { grant_type: "password" }, "unsupported_grant_type"],
    ["no code", { code: null }, "invalid_request"],
    ["an empty code", { code: "" }, "invalid_request"],
    ["an empty redirect_uri", { redirect_uri: "" }, "invalid_request"],
    ["no PKCE verifier", { code_verifier: null }, "invalid_request"],
    ["an empty refresh_token", { grant_type: "refresh_token", refresh_token: "" }, "invalid_request"],
  ])("refuses %s", async (_, fields, error) => {
    const { code, link } = await codeForFakeApp(await seedWorkOSUser({ email: "ada@example.com" }));

    await expectRefused(await postToToken(tokenRequestFields(code, link, fields)), 400, error);
  });

  it("refuses a parameter sent twice", async () => {
    const { code, link } = await codeForFakeApp(await seedWorkOSUser({ email: "ada@example.com" }));
    const body = `${new URLSearchParams(tokenRequestFields(code, link))}&redirect_uri=${encodeURIComponent("http://localhost:1/auth/callback")}`;

    const refused = await exports.default.fetch(`${TEST_ORIGIN}/token`, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Authorization: `Basic ${btoa(`${FAKE_APP.id}:${FAKE_APP_SECRET}`)}`,
      },
      body,
    });

    await expectRefused(refused, 400, "invalid_request");
  });

  it("refuses a body that isn't a form, and GET", async () => {
    const json = await exports.default.fetch(`${TEST_ORIGIN}/token`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    const get = await exports.default.fetch(`${TEST_ORIGIN}/token`);

    await expectRefused(json, 400, "invalid_request");
    expect(get.status).toBe(405);
  });

  it("refuses a sender's 601st request in a minute with Retry-After", async () => {
    const sender = new TestBrowser().ipAddress;
    for (let batch = 0; batch < 10; batch++) {
      // oxlint-disable-next-line no-await-in-loop -- keep concurrent worker fetches bounded
      await Promise.all(Array.from({ length: 60 }, sendFrom(sender)));
    }

    const refused = await sendFrom(sender)();

    expect(refused.status).toBe(429);
    expect(refused.headers.get("Retry-After")).toBe("60");
    expect((await sendFrom(new TestBrowser().ipAddress)()).status).toBe(400);
  });
});

describe("/userinfo", () => {
  it("tells the bearer of an access token who it was issued for, by GET or POST", async () => {
    const ada = await seedWorkOSUser({ email: "ada@example.com", firstName: "Ada", emailVerified: true });
    const accessToken = await accessTokenFor(ada);

    const responses = [await userInfo(accessToken), await userInfo(accessToken, "POST")];

    expect(responses.map((response) => response.status)).toEqual([200, 200]);
    for (const profile of await Promise.all(responses.map(async (response) => response.json()))) {
      expect(profile).toEqual({
        sub: expect.stringMatching(/^[0-9A-HJKMNP-TV-Z]{26}$/),
        email: ada.email,
        email_verified: true,
        name: "Ada",
      });
    }
  });

  it("asks for a token when there's none, and refuses one that isn't an access token of ours", async () => {
    const { code, link } = await codeForFakeApp(await seedWorkOSUser({ email: "ada@example.com" }));
    const { id_token } = await (await postToToken(tokenRequestFields(code, link))).json<TokenResponse>();

    const missing = await exports.default.fetch(`${TEST_ORIGIN}/userinfo`);
    const refused = [await userInfo("not-a-token"), await userInfo(id_token)];
    const lowerCase = await exports.default.fetch(`${TEST_ORIGIN}/userinfo`, {
      headers: { Authorization: "bearer not-a-token" },
    });
    const malformedScheme = await exports.default.fetch(`${TEST_ORIGIN}/userinfo`, {
      headers: { Authorization: "Basic dXNlcjpwYXNz" },
    });
    const emptyBearer = await exports.default.fetch(`${TEST_ORIGIN}/userinfo`, {
      headers: { Authorization: "Bearer " },
    });
    refused.push(lowerCase, malformedScheme, emptyBearer);

    expect(missing.status).toBe(401);
    expect(missing.headers.get("WWW-Authenticate")).toBe('Bearer realm="auth"');
    expect(await missing.json()).toEqual({});
    for (const response of refused) {
      expect(response.status).toBe(401);
      expect(response.headers.get("WWW-Authenticate")).toContain('error="invalid_token"');
    }
  });

  it("accepts several spaces after Bearer", async () => {
    const browser = new TestBrowser();
    const { access_token } = await tokensForInviteOnlyApp(browser, await signedInUser(browser));

    const response = await exports.default.fetch(`${TEST_ORIGIN}/userinfo`, {
      headers: { Authorization: `Bearer   ${access_token}` },
    });

    expect(response.status).toBe(200);
  });

  it("answers methods other than GET and POST with 405", async () => {
    const browser = new TestBrowser();
    const { access_token } = await tokensForInviteOnlyApp(browser, await signedInUser(browser));

    const response = await exports.default.fetch(`${TEST_ORIGIN}/userinfo`, {
      method: "PUT",
      headers: { Authorization: `Bearer ${access_token}` },
    });

    expect(response.status).toBe(405);
    expect(response.headers.get("Allow")).toBe("GET, POST");
  });

  it("stops answering once invite-only access is revoked", async () => {
    const browser = new TestBrowser();
    const ada = await signedInUser(browser);
    const { access_token } = await tokensForInviteOnlyApp(browser, ada);

    await revokeInviteOnlyAccess(ada);
    const response = await userInfo(access_token);

    expect(response.status).toBe(401);
    expect(response.headers.get("WWW-Authenticate")).toContain('error="invalid_token"');
  });

  it.each([
    [
      "a changed claim",
      (token: string) => withPart(token, 1, (claims) => ({ ...claims, sub: "01JPJHZN8G9VCX2DJA6ETB34ZM" })),
    ],
    ["an unknown key", (token: string) => withPart(token, 0, (header) => ({ ...header, kid: "someone-elses" }))],
    [
      "alg none",
      (token: string) =>
        `${withPart(token, 0, (header) => ({ ...header, alg: "none" }))
          .split(".")
          .slice(0, 2)
          .join(".")}.`,
    ],
    ["alg HS256", (token: string) => withPart(token, 0, (header) => ({ ...header, alg: "HS256" }))],
    ["a crit header", (token: string) => withPart(token, 0, (header) => ({ ...header, crit: ["exp"] }))],
    ["a short signature", (token: string) => token.slice(0, -10)],
  ])("refuses an access token with %s", async (_, forge) => {
    const accessToken = await accessTokenFor(await seedWorkOSUser({ email: "ada@example.com" }));

    const refused = await userInfo(forge(accessToken));

    expect(refused.status).toBe(401);
    expect(refused.headers.get("WWW-Authenticate")).toContain('error="invalid_token"');
  });

  it("refuses an access token issued by another origin, such as a preview", async () => {
    const accessToken = await accessTokenFor(await seedWorkOSUser({ email: "ada@example.com" }));

    const elsewhere = await exports.default.fetch("https://auth-preview.test/userinfo", {
      headers: { Authorization: `Bearer ${accessToken}` },
    });

    expect(elsewhere.status).toBe(401);
  });

  it("refuses an access token after 5 minutes, or once the person has signed out", async () => {
    const expiring = await accessTokenFor(await seedWorkOSUser({ email: "ada@example.com" }));
    const { code, link, browser } = await codeForFakeApp(await seedWorkOSUser({ email: "grace@example.com" }));
    const { access_token: signedOut } = await (await postToToken(tokenRequestFields(code, link))).json<TokenResponse>();
    await browser.post("/sign-out", { csrf: await hiddenFieldValue(await browser.get("/"), "csrf") });

    const afterSignOut = await userInfo(signedOut);
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 5 * 60 * 1000 + 1000 });
    const afterExpiry = await userInfo(expiring);

    expect([afterSignOut.status, afterExpiry.status]).toEqual([401, 401]);
  });
});

describe("signing keys", () => {
  it("publishes every key with public cache headers, so one can be rotated in before it signs", async () => {
    const response = await exports.default.fetch(`${TEST_ORIGIN}/.well-known/jwks.json`);
    const jwks = await response.json<{ keys: object[] }>();

    expect(response.headers.get("Cache-Control")).toBe("public, max-age=300");
    expect(jwks.keys).toEqual([
      expect.objectContaining({ kid: "test-2026-12-a", kty: "EC", crv: "P-256", alg: "ES256", use: "sig" }),
      expect.objectContaining({ kid: "test-2026-12-b", kty: "EC", crv: "P-256", alg: "ES256", use: "sig" }),
    ]);
    for (const key of jwks.keys) expect(key).not.toHaveProperty("d");
  });

  it("fail closed when none is set: no keys published, no-store cache header, and no tokens issued", async () => {
    const { code, link } = await codeForFakeApp(await seedWorkOSUser({ email: "ada@example.com" }));
    Object.assign(workerEnv, { ID_TOKEN_SIGNING_KEYS: "" });

    const jwksResponse = await exports.default.fetch(`${TEST_ORIGIN}/.well-known/jwks.json`);
    const jwks = await jwksResponse.json();
    const refused = await postToToken(tokenRequestFields(code, link));
    Object.assign(workerEnv, SETTINGS);

    expect(jwksResponse.headers.get("Cache-Control")).toBe("no-store");
    expect(jwks).toEqual({ keys: [] });
    await expectRefused(refused, 503, "server_error");
    expect((await postToToken(tokenRequestFields(code, link))).status).toBe(200);
  });

  it("refuse the repo's example keys outside development, even with a renamed kid", async () => {
    const renamed = JSON.parse(ID_TOKEN_SIGNING_KEYS) as { keys: Record<string, unknown>[] };
    for (const [index, key] of renamed.keys.entries()) key.kid = `prod-2026-${index}`;
    Object.assign(workerEnv, { APP_ENVIRONMENT: "production", ID_TOKEN_SIGNING_KEYS: JSON.stringify(renamed) });

    const jwks = await (await exports.default.fetch(`${TEST_ORIGIN}/.well-known/jwks.json`)).json();

    expect(jwks).toEqual({ keys: [] });
  });

  it("fail closed when the secret can't be used or declares a non-ES256 alg or non-sig use", async () => {
    const badAlg = JSON.parse(ID_TOKEN_SIGNING_KEYS) as { keys: Record<string, unknown>[] };
    if (badAlg.keys[0]) badAlg.keys[0].alg = "RS256";
    Object.assign(workerEnv, { ID_TOKEN_SIGNING_KEYS: JSON.stringify(badAlg) });
    const badAlgJwks = await (await exports.default.fetch(`${TEST_ORIGIN}/.well-known/jwks.json`)).json();

    const badUse = JSON.parse(ID_TOKEN_SIGNING_KEYS) as { keys: Record<string, unknown>[] };
    if (badUse.keys[0]) badUse.keys[0].use = "enc";
    Object.assign(workerEnv, { ID_TOKEN_SIGNING_KEYS: JSON.stringify(badUse) });
    const badUseJwks = await (await exports.default.fetch(`${TEST_ORIGIN}/.well-known/jwks.json`)).json();

    Object.assign(workerEnv, { ID_TOKEN_SIGNING_KEYS: '{"keys":[{"kty":"EC","kid":"half-a-key"}]}' });
    const halfKeyJwks = await (await exports.default.fetch(`${TEST_ORIGIN}/.well-known/jwks.json`)).json();

    expect([badAlgJwks, badUseJwks, halfKeyJwks]).toEqual([{ keys: [] }, { keys: [] }, { keys: [] }]);
  });
});

describe("OpenID discovery", () => {
  it("describes this service to OIDC client libraries", async () => {
    const response = await exports.default.fetch(`${TEST_ORIGIN}/.well-known/openid-configuration`);

    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("public, max-age=300");
    expect(await response.json()).toMatchObject({
      issuer: TEST_ORIGIN,
      authorization_endpoint: `${TEST_ORIGIN}/authorize`,
      token_endpoint: `${TEST_ORIGIN}/token`,
      userinfo_endpoint: `${TEST_ORIGIN}/userinfo`,
      revocation_endpoint: `${TEST_ORIGIN}/revoke`,
      jwks_uri: `${TEST_ORIGIN}/.well-known/jwks.json`,
      response_types_supported: ["code"],
      response_modes_supported: ["query"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      id_token_signing_alg_values_supported: ["ES256"],
      token_endpoint_auth_methods_supported: ["client_secret_basic", "client_secret_post"],
      revocation_endpoint_auth_methods_supported: ["client_secret_basic", "client_secret_post"],
      code_challenge_methods_supported: ["S256"],
      request_uri_parameter_supported: false,
    });
  });
});

/** POSTs nothing to /token from `sender`'s IP address. */
function sendFrom(sender: string) {
  return async () =>
    exports.default.fetch(`${TEST_ORIGIN}/token`, { method: "POST", headers: { "CF-Connecting-IP": sender } });
}

async function accessTokenFor(user: Parameters<typeof codeForFakeApp>[0]): Promise<string> {
  const { code, link } = await codeForFakeApp(user);
  return (await (await postToToken(tokenRequestFields(code, link))).json<TokenResponse>()).access_token;
}

async function userInfo(accessToken: string, method: "GET" | "POST" = "GET"): Promise<Response> {
  return exports.default.fetch(`${TEST_ORIGIN}/userinfo`, {
    method,
    headers: { Authorization: `Bearer ${accessToken}` },
  });
}

/** `token` with one of its parts (0 the header, 1 the claims) rewritten, keeping the original signature. */
function withPart(token: string, index: 0 | 1, change: (part: Record<string, unknown>) => Record<string, unknown>) {
  const parts = token.split(".");
  const decoded = JSON.parse(atob((parts[index] ?? "").replaceAll("-", "+").replaceAll("_", "/"))) as Record<
    string,
    unknown
  >;
  parts[index] = btoa(JSON.stringify(change(decoded)))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
  return parts.join(".");
}

async function expectRefused(response: Response, status: number, error: string) {
  expect(response.status).toBe(status);
  expect(await response.json()).toMatchObject({ error });
}

async function signedInUser(browser: TestBrowser): Promise<User> {
  const ada = await seedWorkOSUser({ email: "ada@example.com", firstName: "Ada" });
  await signIn(browser, ada);
  return ada;
}
