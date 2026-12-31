import { env } from "cloudflare:workers";

import { appEnvironmentFrom, findApp } from "~/apps";

import { mayUseApp } from "./app-sign-ins.server";
import { accessTokenSubject, issuerOf, profileClaims } from "./app-tokens.server";
import { liveSession } from "./sessions.server";
import { jwtSigner } from "./signing-keys.server";

/**
 * OIDC UserInfo: the profile claims the ID token carries, for the bearer of an access token from /token, while the
 * auth session it was issued in is live and the account may still use the app. A missing Authorization header gets a
 * bare `Bearer` challenge; a malformed or rejected token gets `invalid_token` (RFC 6750 3.1).
 */
export async function respondWithUserInfo(request: Request): Promise<Response> {
  const authorization = request.headers.get("Authorization");
  if (authorization === null) return unauthorized('Bearer realm="auth"', {});
  // Auth schemes are case-insensitive (RFC 7235), separated from the token by 1*SP.
  const accessToken = authorization.match(/^Bearer +([\w.~+/-]+=*)$/i)?.[1];
  if (!accessToken) return invalidToken();
  const signer = await jwtSigner();
  const subject = signer && (await accessTokenSubject(signer, accessToken, issuerOf(request)));
  const app = subject && findApp(subject.clientId, appEnvironmentFrom(env.APP_ENVIRONMENT));
  const session = app && (await liveSession(subject.sessionId, subject.accountId));
  if (!session || !(await mayUseApp(app, session.accountId))) return invalidToken();
  return Response.json(profileClaims(session), { headers: { "Cache-Control": "no-store" } });
}

function invalidToken(): Response {
  return unauthorized('Bearer realm="auth", error="invalid_token"', { error: "invalid_token" });
}

/** 401 with a Bearer challenge. No error code when no token was sent at all (RFC 6750 3.1). */
function unauthorized(challenge: string, body: { error?: "invalid_token" }): Response {
  return Response.json(body, { status: 401, headers: { "WWW-Authenticate": challenge } });
}
