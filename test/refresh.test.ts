import type { User } from "@workos-inc/node";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";

import { appSignInLink, press } from "./support/app-sign-in";
import { hiddenFieldValue, TestBrowser } from "./support/browser";
import { signIn } from "./support/sign-in";
import {
  codeForFakeApp,
  FAKE_APP_SECRET,
  postRefresh,
  postToRevoke,
  postToToken,
  tokenRequestFields,
  type TokenResponse,
  tokensForFakeApp,
  verifiedIdToken,
} from "./support/token";
import { seedWorkOSUser } from "./support/workos-emulator";

const DAY = 24 * 60 * 60 * 1000;
const INVITE_ONLY_APP = { id: "fake-invite-only-app", secret: FAKE_APP_SECRET };

afterEach(() => {
  vi.useRealTimers();
});

describe("redeeming a code", () => {
  it("also returns a refresh token, so the app can stay signed in", async () => {
    const { tokens } = await tokensForFakeApp(await seedWorkOSUser({ email: "ada@example.com" }));

    expect(tokens.refresh_token).toEqual(expect.any(String));
  });

  it("twice revokes the app session the first redemption started (RFC 6749 4.1.2)", async () => {
    const { code, link } = await codeForFakeApp(await seedWorkOSUser({ email: "ada@example.com" }));
    const { refresh_token } = await (await postToToken(tokenRequestFields(code, link))).json<TokenResponse>();

    await postToToken(tokenRequestFields(code, link));

    await expectInvalidGrant(await postRefresh(refresh_token));
  });

  it("by another app revokes nothing", async () => {
    const { code, link } = await codeForFakeApp(await seedWorkOSUser({ email: "ada@example.com" }));
    const { refresh_token } = await (await postToToken(tokenRequestFields(code, link))).json<TokenResponse>();

    await postToToken(tokenRequestFields(code, link), INVITE_ONLY_APP);

    expect((await postRefresh(refresh_token)).status).toBe(200);
  });
});

describe("refreshing", () => {
  it("returns new ID and access tokens and a new refresh token, retiring the old one", async () => {
    const ada = await seedWorkOSUser({ email: "ada@example.com", firstName: "Ada", emailVerified: true });
    const { tokens: first } = await tokensForFakeApp(ada);

    const response = await postRefresh(first.refresh_token);

    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    const refreshed = await response.json<TokenResponse>();
    expect(refreshed).toMatchObject({ token_type: "Bearer", expires_in: 300, access_token: expect.any(String) });
    expect(refreshed.refresh_token).not.toBe(first.refresh_token);
    const { claims } = await verifiedIdToken(refreshed.id_token);
    expect(claims).toMatchObject({
      sub: (await verifiedIdToken(first.id_token)).claims.sub,
      email: ada.email,
      email_verified: true,
      name: "Ada",
    });
    expect(claims).not.toHaveProperty("nonce");
    expect((await postRefresh(refreshed.refresh_token)).status).toBe(200);
  });

  it("keeps the app signed in for 30 days from its last refresh", async () => {
    const { tokens } = await tokensForFakeApp(await seedWorkOSUser({ email: "ada@example.com" }));
    const start = Date.now();
    vi.useFakeTimers({ toFake: ["Date"], now: start + 29 * DAY });
    const { refresh_token } = await (await postRefresh(tokens.refresh_token)).json<TokenResponse>();

    vi.setSystemTime(start + 58 * DAY);
    const { refresh_token: latest } = await (await postRefresh(refresh_token)).json<TokenResponse>();
    vi.setSystemTime(start + 88 * DAY + 1000);

    await expectInvalidGrant(await postRefresh(latest));
  });

  it("works only for the app the refresh token was issued to, and another app trying doesn't revoke it", async () => {
    const { tokens } = await tokensForFakeApp(await seedWorkOSUser({ email: "ada@example.com" }));

    await expectInvalidGrant(await postRefresh(tokens.refresh_token, INVITE_ONLY_APP));

    expect((await postRefresh(tokens.refresh_token)).status).toBe(200);
  });

  it("needs the app's client secret", async () => {
    const { tokens } = await tokensForFakeApp(await seedWorkOSUser({ email: "ada@example.com" }));

    const refused = await postRefresh(tokens.refresh_token, { id: "fake-app", secret: "not-the-secret" });

    expect(refused.status).toBe(401);
    expect((await postRefresh(tokens.refresh_token)).status).toBe(200);
  });

  it.each([["not-a-refresh-token"], ["01JPJHZN8G9VCX2DJA6ETB34ZM.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"]])(
    "refuses a token it never issued: %s",
    async (refreshToken) => {
      await expectInvalidGrant(await postRefresh(refreshToken));
    },
  );

  it("refuses a scope beyond openid, email and profile", async () => {
    const { tokens } = await tokensForFakeApp(await seedWorkOSUser({ email: "ada@example.com" }));

    const refused = await postToToken({
      grant_type: "refresh_token",
      refresh_token: tokens.refresh_token,
      scope: "admin",
    });

    expect(refused.status).toBe(400);
    expect(await refused.json()).toMatchObject({ error: "invalid_scope" });
  });
});

describe("reusing a retired refresh token", () => {
  it("revokes every token in its family, so a stolen token stops working for the thief and the app", async () => {
    const { tokens } = await tokensForFakeApp(await seedWorkOSUser({ email: "ada@example.com" }));
    const { refresh_token: current } = await (await postRefresh(tokens.refresh_token)).json<TokenResponse>();
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 31 * 1000 });

    await expectInvalidGrant(await postRefresh(tokens.refresh_token));

    await expectInvalidGrant(await postRefresh(current));
  });

  it("within 30 seconds gets the same new refresh token, so two requests refreshing at once both stay signed in", async () => {
    const { tokens } = await tokensForFakeApp(await seedWorkOSUser({ email: "ada@example.com" }));

    const [first, second] = await Promise.all([postRefresh(tokens.refresh_token), postRefresh(tokens.refresh_token)]);

    expect([first.status, second.status]).toEqual([200, 200]);
    const [firstTokens, secondTokens] = await Promise.all([first.json<TokenResponse>(), second.json<TokenResponse>()]);
    expect(secondTokens.refresh_token).toBe(firstTokens.refresh_token);
    expect((await postRefresh(firstTokens.refresh_token)).status).toBe(200);
  });

  it("from before the last refresh revokes the family, even within 30 seconds", async () => {
    const { tokens } = await tokensForFakeApp(await seedWorkOSUser({ email: "ada@example.com" }));
    const { refresh_token: second } = await (await postRefresh(tokens.refresh_token)).json<TokenResponse>();
    const { refresh_token: third } = await (await postRefresh(second)).json<TokenResponse>();

    await expectInvalidGrant(await postRefresh(tokens.refresh_token));

    await expectInvalidGrant(await postRefresh(third));
  });
});

describe("a refresh checks again, and revokes the app session, when", () => {
  it("the person has signed out of the auth service", async () => {
    const { tokens, browser } = await tokensForFakeApp(await seedWorkOSUser({ email: "ada@example.com" }));
    await browser.post("/sign-out", { csrf: await hiddenFieldValue(await browser.get("/"), "csrf") });

    await expectInvalidGrant(await postRefresh(tokens.refresh_token));
  });

  it("the person has signed out, even for a second request refreshing within 30 seconds", async () => {
    const { tokens, browser } = await tokensForFakeApp(await seedWorkOSUser({ email: "ada@example.com" }));
    await postRefresh(tokens.refresh_token);
    await browser.post("/sign-out", { csrf: await hiddenFieldValue(await browser.get("/"), "csrf") });

    await expectInvalidGrant(await postRefresh(tokens.refresh_token));
  });

  it("the account no longer exists", async () => {
    const ada = await seedWorkOSUser({ email: "ada@example.com" });
    const { tokens } = await tokensForFakeApp(ada);
    await deleteAccount(ada);

    await expectInvalidGrant(await postRefresh(tokens.refresh_token));
  });

  it("the app is invite-only and no longer lists the account", async () => {
    const ada = await seedWorkOSUser({ email: "ada@example.com" });
    const refreshToken = await refreshTokenForInviteOnlyApp(ada);
    const first = await postRefresh(refreshToken, INVITE_ONLY_APP);
    const { refresh_token: current } = await first.json<TokenResponse>();
    await env.CORE_DB.prepare(
      `DELETE FROM app_access WHERE app_id = ? AND account_id = (SELECT id FROM accounts WHERE workos_user_id = ?)`,
    )
      .bind(INVITE_ONLY_APP.id, ada.id)
      .run();

    await expectInvalidGrant(await postRefresh(current, INVITE_ONLY_APP));

    await grantInviteOnlyAccess(ada);
    await expectInvalidGrant(await postRefresh(current, INVITE_ONLY_APP));
  });
});

describe("/revoke", () => {
  it("signs the app out: its refresh token stops working", async () => {
    const { tokens } = await tokensForFakeApp(await seedWorkOSUser({ email: "ada@example.com" }));
    const { refresh_token: current } = await (await postRefresh(tokens.refresh_token)).json<TokenResponse>();

    const response = await postToRevoke({ token: current, token_type_hint: "refresh_token" });

    expect(response.status).toBe(200);
    await expectInvalidGrant(await postRefresh(current));
  });

  it("signs the app out given any token from its app session, such as one it has since replaced", async () => {
    const { tokens } = await tokensForFakeApp(await seedWorkOSUser({ email: "ada@example.com" }));
    const { refresh_token: current } = await (await postRefresh(tokens.refresh_token)).json<TokenResponse>();

    await postToRevoke({ token: tokens.refresh_token });

    await expectInvalidGrant(await postRefresh(current));
  });

  it("answers an unknown token, an access token or another app's token exactly as it answers a real one", async () => {
    const { tokens } = await tokensForFakeApp(await seedWorkOSUser({ email: "ada@example.com" }));
    const { tokens: other } = await tokensForFakeApp(await seedWorkOSUser({ email: "grace@example.com" }));

    const answers = await Promise.all([
      postToRevoke({ token: "not-a-token" }),
      postToRevoke({ token: "01JPJHZN8G9VCX2DJA6ETB34ZM.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" }),
      postToRevoke({ token: tokens.access_token, token_type_hint: "access_token" }),
      postToRevoke({ token: other.refresh_token }, INVITE_ONLY_APP),
      postToRevoke({ token: tokens.refresh_token }),
    ]);

    const bodies = await Promise.all(answers.map(async (answer) => answer.text()));

    expect(answers.map((answer) => answer.status)).toEqual([200, 200, 200, 200, 200]);
    expect(new Set(bodies)).toEqual(new Set([""]));
    expect((await postRefresh(other.refresh_token)).status).toBe(200);
  });

  it("needs the app's client secret, and a token", async () => {
    const { tokens } = await tokensForFakeApp(await seedWorkOSUser({ email: "ada@example.com" }));

    const unauthenticated = await postToRevoke({ token: tokens.refresh_token }, null);
    const wrongSecret = await postToRevoke({ token: tokens.refresh_token }, { id: "fake-app", secret: "nope" });
    const noToken = await postToRevoke({});

    expect([unauthenticated.status, wrongSecret.status, noToken.status]).toEqual([401, 401, 400]);
    expect((await postRefresh(tokens.refresh_token)).status).toBe(200);
  });
});

async function expectInvalidGrant(response: Response) {
  expect(response.status).toBe(400);
  expect(await response.json()).toMatchObject({ error: "invalid_grant" });
}

/** Signs `user` in to the invite-only fake app, listing them first, and redeems the code. */
async function refreshTokenForInviteOnlyApp(user: User): Promise<string> {
  const browser = new TestBrowser();
  await signIn(browser, user);
  await grantInviteOnlyAccess(user);
  const link = await appSignInLink({ client_id: INVITE_ONLY_APP.id });
  const code = new URL((await press(browser, link.url, "continue")).headers.get("Location") ?? "").searchParams.get(
    "code",
  );
  const response = await postToToken(tokenRequestFields(code ?? "", link), INVITE_ONLY_APP);
  return (await response.json<TokenResponse>()).refresh_token;
}

async function grantInviteOnlyAccess(user: User): Promise<void> {
  await env.CORE_DB.prepare(
    `INSERT OR IGNORE INTO app_access (app_id, account_id, granted_at)
     SELECT ?, id, ? FROM accounts WHERE workos_user_id = ?`,
  )
    .bind(INVITE_ONLY_APP.id, new Date().toISOString(), user.id)
    .run();
}

/**
 * Deletes the account, and with it everything the database won't let outlive it (foreign keys can't be turned off in
 * D1), as a future account deletion must (PLAN Milestone 3). Nothing deletes accounts yet.
 */
async function deleteAccount(user: User): Promise<void> {
  const account = "(SELECT id FROM accounts WHERE workos_user_id = ?)";
  await env.CORE_DB.batch(
    [
      `DELETE FROM app_sessions WHERE account_id = ${account}`,
      `DELETE FROM authorization_codes WHERE account_id = ${account}`,
      `DELETE FROM app_usage WHERE account_id = ${account}`,
      `DELETE FROM app_access WHERE account_id = ${account}`,
      `DELETE FROM confirm_next_sign_in_to_app WHERE session_id IN (SELECT id FROM sessions WHERE account_id = ${account})`,
      `DELETE FROM sessions WHERE account_id = ${account}`,
      "DELETE FROM accounts WHERE workos_user_id = ?",
    ].map((statement) => env.CORE_DB.prepare(statement).bind(user.id)),
  );
}
