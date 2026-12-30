import { env } from "cloudflare:workers";

import { base64Url } from "./tokens.server";

/** How long an ID token is good for: long enough for the app to read it once, at its callback. */
export const ID_TOKEN_LIFETIME_SECONDS = 5 * 60;

/** A public signing key as `/.well-known/jwks.json` publishes it. */
export interface PublishedKey {
  kty: "EC";
  crv: "P-256";
  x: string;
  y: string;
  kid: string;
  alg: "ES256";
  use: "sig";
}

interface SigningKey {
  privateKey: CryptoKey;
  published: PublishedKey;
}

/** What an ID token says about the person, for the app it's addressed to (PLAN 1.6). */
export interface IdTokenClaims {
  /** The auth service's own origin. */
  iss: string;
  /** The account ID: what apps key their data on. */
  sub: string;
  /** The app's ID. */
  aud: string;
  nonce: string | null;
  email: string;
  email_verified: boolean;
  name: string | null;
  picture: string | null;
}

/**
 * Every key in `ID_TOKEN_SIGNING_KEYS`, public halves only, so apps can check tokens signed with any of them. Empty
 * while the secret isn't set (production until A5).
 */
export async function publishedSigningKeys(): Promise<PublishedKey[]> {
  return ((await signingKeys()) ?? []).map((key) => key.published);
}

/** Whether ID tokens can be signed here. Production can't until A5 sets `ID_TOKEN_SIGNING_KEYS`. */
export async function canSignIdTokens(): Promise<boolean> {
  return (await signingKeys()) !== null;
}

/**
 * An ES256 JWT carrying `claims`, signed with the first key in `ID_TOKEN_SIGNING_KEYS` and good for 5 minutes. Claims
 * we don't have (no nonce, name or picture) are left out rather than sent as null. Null if no key is set.
 */
export async function signIdToken(claims: IdTokenClaims): Promise<string | null> {
  const [key] = (await signingKeys()) ?? [];
  if (!key) return null;
  const issuedAt = Math.floor(Date.now() / 1000);
  const header = { alg: "ES256", typ: "JWT", kid: key.published.kid };
  const payload = withoutNulls({ ...claims, iat: issuedAt, exp: issuedAt + ID_TOKEN_LIFETIME_SECONDS });
  const signingInput = `${base64UrlJson(header)}.${base64UrlJson(payload)}`;
  // Web Crypto's ECDSA signature is r and s side by side, exactly what JWS's ES256 asks for.
  const signature = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    key.privateKey,
    new TextEncoder().encode(signingInput),
  );
  return `${signingInput}.${base64Url(signature)}`;
}

/**
 * The keys in `ID_TOKEN_SIGNING_KEYS`: a JWK Set of private P-256 keys, each with a unique `kid`. The first signs;
 * all are published, so a new key can be published before it signs and an old one kept until its tokens expire. Null
 * when the secret isn't set, or can't be used (which is logged, without the secret).
 */
async function signingKeys(): Promise<SigningKey[] | null> {
  const secret: unknown = Reflect.get(env, "ID_TOKEN_SIGNING_KEYS");
  if (typeof secret !== "string" || !secret) return null;
  try {
    const { keys } = JSON.parse(secret) as { keys?: unknown };
    if (!Array.isArray(keys) || keys.length === 0) throw new Error("It has no keys");
    const imported = await Promise.all(keys.map(importSigningKey));
    if (new Set(imported.map((key) => key.published.kid)).size !== imported.length) {
      throw new Error("Two keys share a kid");
    }
    return imported;
  } catch (error) {
    console.error("ID_TOKEN_SIGNING_KEYS can't be used", error instanceof Error ? error.message : typeof error);
    return null;
  }
}

async function importSigningKey(jwk: unknown): Promise<SigningKey> {
  if (!isPrivateP256Jwk(jwk)) throw new Error("A key isn't a private P-256 JWK with a kid");
  const { kty, crv, x, y, d, kid } = jwk;
  const privateKey = await crypto.subtle.importKey(
    "jwk",
    { kty, crv, x, y, d },
    { name: "ECDSA", namedCurve: crv },
    false,
    ["sign"],
  );
  return { privateKey, published: { kty, crv, x, y, kid, alg: "ES256", use: "sig" } };
}

function isPrivateP256Jwk(
  jwk: unknown,
): jwk is { kty: "EC"; crv: "P-256"; x: string; y: string; d: string; kid: string } {
  if (typeof jwk !== "object" || jwk === null) return false;
  const { kty, crv, x, y, d, kid } = jwk as Record<string, unknown>;
  return (
    kty === "EC" &&
    crv === "P-256" &&
    [x, y, d].every((part) => typeof part === "string") &&
    typeof kid === "string" &&
    kid !== ""
  );
}

function withoutNulls(claims: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(claims).filter(([, value]) => value !== null));
}

function base64UrlJson(value: unknown): string {
  return base64Url(new TextEncoder().encode(JSON.stringify(value)));
}
