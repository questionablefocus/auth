import type { User } from "@workos-inc/node";
import { env, exports } from "cloudflare:workers";
import { createLocalJWKSet, type JWTPayload, jwtVerify } from "jose";
import { expect } from "vitest";

import { appCallback, type AppSignInLink, appSignInLink, continueToApp, FAKE_APP } from "./app-sign-in";
import { TEST_ORIGIN, TestBrowser } from "./browser";
import { workerSetting } from "./env";
import { signIn } from "./sign-in";

/** The fake app's client secret, as vitest.config.ts gives it to the Worker. */
export const FAKE_APP_SECRET = workerSetting("FAKE_APP_CLIENT_SECRET");

/**
 * Signs `user` in, in a new browser, and continues to the fake app, as far as the app's callback. Returns the code it was sent, the link
 * it started from (with its PKCE verifier and nonce), and the browser, still signed in.
 */
export async function codeForFakeApp(
  user: User,
  parameters: Record<string, string | null> = {},
): Promise<{ code: string; link: AppSignInLink; browser: TestBrowser }> {
  const browser = new TestBrowser();
  await signIn(browser, user);
  const link = await appSignInLink(parameters);
  const toApp = await continueToApp(browser, link.url);
  const code = appCallback(toApp).parameters.get("code");
  if (!code) throw new Error("The fake app's callback got no code");
  return { code, link, browser };
}

/** The fake app's token request for `code`, as its server would send it, with any `fields` replaced or (null) removed. */
export function tokenRequestFields(
  code: string,
  link: AppSignInLink,
  fields: Record<string, string | null> = {},
): Record<string, string> {
  const allFields = {
    grant_type: "authorization_code",
    code,
    redirect_uri: FAKE_APP.callback,
    code_verifier: link.codeVerifier,
    ...fields,
  };
  return Object.fromEntries(Object.entries(allFields).filter((entry): entry is [string, string] => entry[1] !== null));
}

/** An app's server, authenticated as `client` with HTTP Basic (unless it's null). */
type AppClient = { id: string; secret: string } | null;

const FAKE_APP_CLIENT: AppClient = { id: FAKE_APP.id, secret: FAKE_APP_SECRET };

/** The invite-only fake app (app/apps.ts), which shares the fake app's client secret. */
export const INVITE_ONLY_APP = { id: "fake-invite-only-app", secret: FAKE_APP_SECRET } as const;

/** POSTs `fields` to /token, as `client`. */
export async function postToToken(fields: Record<string, string>, client = FAKE_APP_CLIENT): Promise<Response> {
  return postAsApp("/token", fields, client);
}

async function postAsApp(path: string, fields: Record<string, string>, client: AppClient): Promise<Response> {
  const headers = new Headers({ "Content-Type": "application/x-www-form-urlencoded" });
  if (client) {
    const credentials = `${encodeURIComponent(client.id)}:${encodeURIComponent(client.secret)}`;
    headers.set("Authorization", `Basic ${btoa(credentials)}`);
  }
  return exports.default.fetch(`${TEST_ORIGIN}${path}`, { method: "POST", headers, body: new URLSearchParams(fields) });
}

/**
 * The ID token's claims, once `jose` (an independent, standard implementation) has checked it as an app would:
 * signature against the published keys, ES256, issuer, audience, expiry. Throws if any check fails.
 */
export async function verifiedIdToken(idToken: string) {
  const jwks = await (
    await exports.default.fetch(`${TEST_ORIGIN}/.well-known/jwks.json`)
  ).json<Parameters<typeof createLocalJWKSet>[0]>();
  const { payload, protectedHeader } = await jwtVerify<JWTPayload & Record<string, unknown>>(
    idToken,
    createLocalJWKSet(jwks),
    {
      issuer: TEST_ORIGIN,
      audience: FAKE_APP.id,
      algorithms: ["ES256"],
    },
  );
  return { claims: payload, header: protectedHeader };
}

/** What /token returns (RFC 6749 5.1). */
export interface TokenResponse {
  access_token: string;
  id_token: string;
  token_type: string;
  expires_in: number;
  refresh_token: string;
}

/**
 * Signs `user` in to the fake app, in a new browser, and redeems the code as the app's server would. Returns its tokens
 * and the browser, still signed in to the auth service.
 */
export async function tokensForFakeApp(
  user: User,
  parameters: Record<string, string | null> = {},
): Promise<{ tokens: TokenResponse; browser: TestBrowser }> {
  const { code, link, browser } = await codeForFakeApp(user, parameters);
  const response = await postToToken(tokenRequestFields(code, link));
  if (response.status !== 200) throw new Error(`/token answered ${response.status}`);
  return { tokens: await response.json<TokenResponse>(), browser };
}

/** The app's server refreshing its app session with `refreshToken`, as `client`. */
export async function postRefresh(refreshToken: string, client = FAKE_APP_CLIENT): Promise<Response> {
  return postToToken({ grant_type: "refresh_token", refresh_token: refreshToken }, client);
}

/** The app's server revoking a token at /revoke (RFC 7009), as `client`. */
export async function postToRevoke(fields: Record<string, string>, client = FAKE_APP_CLIENT): Promise<Response> {
  return postAsApp("/revoke", fields, client);
}

/** Lists `user` among the accounts the invite-only fake app allows (Q1). */
export async function grantInviteOnlyAccess(user: User): Promise<void> {
  await env.CORE_DB.prepare(
    `INSERT OR IGNORE INTO app_access (app_id, account_id, granted_at)
     SELECT ?, id, ? FROM accounts WHERE workos_user_id = ?`,
  )
    .bind(INVITE_ONLY_APP.id, new Date().toISOString(), user.id)
    .run();
}

/** Takes `user` off the invite-only fake app's list. */
export async function revokeInviteOnlyAccess(user: User): Promise<void> {
  await env.CORE_DB.prepare(
    "DELETE FROM app_access WHERE app_id = ? AND account_id = (SELECT id FROM accounts WHERE workos_user_id = ?)",
  )
    .bind(INVITE_ONLY_APP.id, user.id)
    .run();
}

/**
 * Lets `user` use the invite-only fake app, signs in to it from `browser` (already signed in as them) and redeems the
 * code as the app's server would. Returns its tokens.
 */
export async function tokensForInviteOnlyApp(browser: TestBrowser, user: User): Promise<TokenResponse> {
  await grantInviteOnlyAccess(user);
  const link = await appSignInLink({ client_id: INVITE_ONLY_APP.id });
  const code = appCallback(await continueToApp(browser, link.url)).parameters.get("code") ?? "";
  const response = await postToToken(tokenRequestFields(code, link), INVITE_ONLY_APP);
  if (response.status !== 200) throw new Error(`/token answered ${response.status}`);
  return response.json<TokenResponse>();
}

/** /token refusing a refresh token: the app is signed out (RFC 6749 5.2). */
export async function expectInvalidGrant(response: Response): Promise<void> {
  expect(response.status).toBe(400);
  expect(await response.json()).toMatchObject({ error: "invalid_grant" });
}
