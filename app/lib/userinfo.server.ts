import { accessTokenSubject, issuerOf, profileClaims } from "./app-tokens.server";
import { liveSession } from "./sessions.server";
import { jwtSigner } from "./signing-keys.server";

/**
 * OIDC UserInfo: the profile claims the ID token carries, for the bearer of an access token from /token, while the
 * auth session it was issued in is live. A missing token gets a bare `Bearer` challenge; a bad one `invalid_token`
 * (RFC 6750 3.1).
 */
export async function respondWithUserInfo(request: Request): Promise<Response> {
  const accessToken = request.headers.get("Authorization")?.match(/^Bearer ([\w.~+/-]+=*)$/)?.[1];
  if (!accessToken) return unauthorized('Bearer realm="auth"');
  const signer = await jwtSigner();
  const subject = signer && (await accessTokenSubject(signer, accessToken, issuerOf(request)));
  const session = subject && (await liveSession(subject.sessionId, subject.accountId));
  if (!session) return unauthorized('Bearer realm="auth", error="invalid_token"');
  return Response.json(profileClaims(session), { headers: { "Cache-Control": "no-store" } });
}

function unauthorized(challenge: string): Response {
  return Response.json({ error: "invalid_token" }, { status: 401, headers: { "WWW-Authenticate": challenge } });
}
