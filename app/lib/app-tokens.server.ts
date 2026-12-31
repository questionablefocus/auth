import type { SignedInSession } from "./sessions.server";
import type { JwtSigner } from "./signing-keys.server";
import { newToken } from "./tokens.server";

/** How long ID and access tokens are good for: long enough to read once at the callback and ask /userinfo. */
export const TOKEN_LIFETIME_SECONDS = 5 * 60;

/**
 * The `iss` of every token, and discovery's `issuer`: this service's own origin. A preview deployment is therefore its
 * own issuer, and its tokens are never accepted by production apps.
 */
export function issuerOf(request: Request): string {
  return new URL(request.url).origin;
}

/** What the ID token and /userinfo say about the person (PLAN 1.6). Claims we don't have are left out. */
export function profileClaims({ accountId, account }: SignedInSession) {
  return {
    sub: accountId,
    email: account.email,
    email_verified: account.emailVerified,
    name: account.name ?? undefined,
    picture: account.pictureUrl ?? undefined,
  };
}

/**
 * The tokens /token returns for a sign-in to `appId`: an ID token (`typ: JWT`, `aud` the app) with the person's
 * profile and the app's `nonce`, and an access token (`typ: at+jwt`, RFC 9068, `aud` this service) for /userinfo, tied
 * to the auth session it was issued in.
 */
export async function issueAppTokens(
  signer: JwtSigner,
  { issuer, appId, session, nonce }: { issuer: string; appId: string; session: SignedInSession; nonce: string | null },
): Promise<{ idToken: string; accessToken: string }> {
  const iat = Math.floor(Date.now() / 1000);
  const exp = iat + TOKEN_LIFETIME_SECONDS;
  const [idToken, accessToken] = await Promise.all([
    signer.sign("JWT", { iss: issuer, aud: appId, iat, exp, nonce: nonce ?? undefined, ...profileClaims(session) }),
    signer.sign("at+jwt", {
      iss: issuer,
      aud: issuer,
      sub: session.accountId,
      client_id: appId,
      sid: session.sessionId,
      iat,
      exp,
      jti: newToken(),
    }),
  ]);
  return { idToken, accessToken };
}

/**
 * The account, auth session and app an access token was issued for, if it's one of ours (signature, `typ`, issuer,
 * audience) and hasn't expired.
 */
export async function accessTokenSubject(
  signer: JwtSigner,
  accessToken: string,
  issuer: string,
): Promise<{ accountId: string; sessionId: string; clientId: string } | null> {
  const claims = await signer.verify(accessToken, "at+jwt");
  if (!claims || claims.iss !== issuer || claims.aud !== issuer) return null;
  const { sub, sid, client_id: clientId, iat, exp } = claims;
  if (typeof iat !== "number" || !Number.isFinite(iat)) return null;
  if (typeof exp !== "number" || !Number.isFinite(exp) || exp <= Date.now() / 1000) return null;
  if (typeof sub !== "string" || !sub || typeof sid !== "string" || !sid || typeof clientId !== "string" || !clientId) {
    return null;
  }
  return { accountId: sub, sessionId: sid, clientId };
}
