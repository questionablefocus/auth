import { env, exports } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";

import { FAKE_APP } from "./support/app-sign-in";
import { TEST_ORIGIN, TestBrowser, hiddenFieldValue } from "./support/browser";
import { codeForFakeApp, FAKE_APP_SECRET, postToToken, tokenRequestFields, verifiedIdToken } from "./support/token";
import { seedWorkOSUser } from "./support/workos-emulator";

/** The Worker reads `env` on every request, so changing it here changes what the Worker sees. */
const workerEnv: { APP_ENVIRONMENT: string; FAKE_APP_CLIENT_SECRET: string; ID_TOKEN_SIGNING_KEYS: string } = env;
const SETTINGS = { ...workerEnv };

afterEach(() => {
  vi.useRealTimers();
  Object.assign(workerEnv, SETTINGS);
});

interface TokenResponse {
  id_token: string;
  token_type: string;
  expires_in: number;
}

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
    expect(body).toMatchObject({ token_type: "Bearer", expires_in: 300 });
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
    ["another grant type", { grant_type: "refresh_token" }, "unsupported_grant_type"],
    ["no code", { code: null }, "invalid_request"],
    ["no PKCE verifier", { code_verifier: null }, "invalid_request"],
  ])("refuses %s", async (_, fields, error) => {
    const { code, link } = await codeForFakeApp(await seedWorkOSUser({ email: "ada@example.com" }));

    await expectRefused(await postToToken(tokenRequestFields(code, link, fields)), 400, error);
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

  it("refuses a sender's 61st request in a minute", async () => {
    const sender = new TestBrowser().ipAddress;
    await Promise.all(Array.from({ length: 60 }, sendFrom(sender)));

    const refused = await sendFrom(sender)();

    expect(refused.status).toBe(429);
    expect((await sendFrom(new TestBrowser().ipAddress)()).status).toBe(400);
  });
});

describe("signing keys", () => {
  it("publishes every key, so one can be rotated in before it signs and kept until its tokens expire", async () => {
    const jwks = await (await exports.default.fetch(`${TEST_ORIGIN}/.well-known/jwks.json`)).json<{ keys: object[] }>();

    expect(jwks.keys).toEqual([
      expect.objectContaining({ kid: "test-2026-12-a", kty: "EC", crv: "P-256", alg: "ES256", use: "sig" }),
      expect.objectContaining({ kid: "test-2026-12-b", kty: "EC", crv: "P-256", alg: "ES256", use: "sig" }),
    ]);
    for (const key of jwks.keys) expect(key).not.toHaveProperty("d");
  });

  it("fail closed when none is set, as in production until A5: no keys published and no tokens issued", async () => {
    const { code, link } = await codeForFakeApp(await seedWorkOSUser({ email: "ada@example.com" }));
    Object.assign(workerEnv, { ID_TOKEN_SIGNING_KEYS: "" });

    const jwks = await (await exports.default.fetch(`${TEST_ORIGIN}/.well-known/jwks.json`)).json();
    const refused = await postToToken(tokenRequestFields(code, link));
    Object.assign(workerEnv, SETTINGS);

    expect(jwks).toEqual({ keys: [] });
    await expectRefused(refused, 503, "server_error");
    expect((await postToToken(tokenRequestFields(code, link))).status).toBe(200);
  });

  it("fail closed when the secret can't be used", async () => {
    Object.assign(workerEnv, { ID_TOKEN_SIGNING_KEYS: '{"keys":[{"kty":"EC","kid":"half-a-key"}]}' });

    const jwks = await (await exports.default.fetch(`${TEST_ORIGIN}/.well-known/jwks.json`)).json();

    expect(jwks).toEqual({ keys: [] });
  });
});

describe("OpenID discovery", () => {
  it("describes this service to OIDC client libraries", async () => {
    const response = await exports.default.fetch(`${TEST_ORIGIN}/.well-known/openid-configuration`);

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      issuer: TEST_ORIGIN,
      authorization_endpoint: `${TEST_ORIGIN}/authorize`,
      token_endpoint: `${TEST_ORIGIN}/token`,
      jwks_uri: `${TEST_ORIGIN}/.well-known/jwks.json`,
      response_types_supported: ["code"],
      id_token_signing_alg_values_supported: ["ES256"],
      token_endpoint_auth_methods_supported: ["client_secret_basic", "client_secret_post"],
      code_challenge_methods_supported: ["S256"],
    });
  });
});

/** POSTs nothing to /token from `sender`'s IP address. */
function sendFrom(sender: string) {
  return async () =>
    exports.default.fetch(`${TEST_ORIGIN}/token`, { method: "POST", headers: { "CF-Connecting-IP": sender } });
}

async function expectRefused(response: Response, status: number, error: string) {
  expect(response.status).toBe(status);
  expect(await response.json()).toMatchObject({ error });
}
