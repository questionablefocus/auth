import type { User } from "@workos-inc/node";
import { exports } from "cloudflare:workers";
import { createLocalJWKSet, type JWTPayload, jwtVerify } from "jose";

import { appSignInEnv } from "~/lib/app-sign-in-env.server";

import { appCallback, type AppSignInLink, appSignInLink, FAKE_APP, press } from "./app-sign-in";
import { TEST_ORIGIN, TestBrowser } from "./browser";
import { signIn } from "./sign-in";

/** The fake app's client secret, as vitest.config.ts gives it to the Worker. */
export const FAKE_APP_SECRET = appSignInEnv.FAKE_APP_CLIENT_SECRET ?? "";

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
  const authorizePage = await browser.get(link.url);
  // A returning account goes straight back to the app; a new one presses Continue first.
  const toApp = authorizePage.status === 302 ? authorizePage : await press(browser, link.url, "continue");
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

/** POSTs to /token, authenticating with HTTP Basic as `client` unless it's null. */
export async function postToToken(
  fields: Record<string, string>,
  client: { id: string; secret: string } | null = { id: FAKE_APP.id, secret: FAKE_APP_SECRET },
): Promise<Response> {
  const headers = new Headers({ "Content-Type": "application/x-www-form-urlencoded" });
  if (client) {
    const credentials = `${encodeURIComponent(client.id)}:${encodeURIComponent(client.secret)}`;
    headers.set("Authorization", `Basic ${btoa(credentials)}`);
  }
  return exports.default.fetch(`${TEST_ORIGIN}/token`, { method: "POST", headers, body: new URLSearchParams(fields) });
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

/** The fake app's server refreshing its app session with `refreshToken`, authenticating as `client`. */
export async function postRefresh(
  refreshToken: string,
  client?: { id: string; secret: string } | null,
): Promise<Response> {
  return postToToken({ grant_type: "refresh_token", refresh_token: refreshToken }, client);
}

/** The fake app's server revoking `token` at /revoke (RFC 7009), authenticating with HTTP Basic as `client`. */
export async function postToRevoke(
  fields: Record<string, string>,
  client: { id: string; secret: string } | null = { id: FAKE_APP.id, secret: FAKE_APP_SECRET },
): Promise<Response> {
  const headers = new Headers({ "Content-Type": "application/x-www-form-urlencoded" });
  if (client) headers.set("Authorization", `Basic ${btoa(`${client.id}:${client.secret}`)}`);
  return exports.default.fetch(`${TEST_ORIGIN}/revoke`, { method: "POST", headers, body: new URLSearchParams(fields) });
}
