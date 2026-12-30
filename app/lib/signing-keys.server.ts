import { appEnvironmentFrom, type AppEnvironment } from "~/apps";

import { appSignInEnv } from "./app-sign-in-env.server";
import { base64Url, bytesFromBase64Url } from "./tokens.server";

export const SIGNING_ALGORITHM = "ES256";

/** ID tokens are `JWT`; access tokens `at+jwt` (RFC 9068), so neither can be passed off as the other. */
export type JwtType = "JWT" | "at+jwt";

/** A public signing key as `/.well-known/jwks.json` publishes it. */
export interface PublishedKey {
  kty: "EC";
  crv: "P-256";
  x: string;
  y: string;
  kid: string;
  alg: typeof SIGNING_ALGORITHM;
  use: "sig";
}

/** Signs and checks the JWTs this service issues, with the keys in `ID_TOKEN_SIGNING_KEYS`. */
export interface JwtSigner {
  /** Every key's public half, so apps can check tokens signed with any of them. */
  publishedKeys: PublishedKey[];
  /** A JWT of `type` carrying `claims`, signed with the first key. */
  sign(type: JwtType, claims: object): Promise<string>;
  /** The claims of a JWT of `type` signed with any of the keys, or null. Checks only the signature and type. */
  verify(token: string, type: JwtType): Promise<Record<string, unknown> | null>;
}

interface SigningKey {
  privateKey: CryptoKey;
  publicKey: CryptoKey;
  published: PublishedKey;
}

/** Keys anyone can read in this public repo (`.dev.vars.example`, `vitest.config.ts`): development only. */
function isExampleKey(kid: string): boolean {
  return kid === "local-development" || kid.startsWith("test-");
}

let loaded: { setting: string; signer: Promise<JwtSigner | null> } | undefined;

/**
 * The signer for `ID_TOKEN_SIGNING_KEYS`: a JWK Set of private P-256 keys, each with a unique `kid`. The first signs;
 * all are published, so a new key can be published before it signs and an old one kept until its tokens expire. Null
 * while the secret isn't set (production until A5) or can't be used, which is logged without the secret. Loaded once
 * per isolate for each value of the secret.
 */
export async function jwtSigner(): Promise<JwtSigner | null> {
  const secret = appSignInEnv.ID_TOKEN_SIGNING_KEYS ?? "";
  const environment = appEnvironmentFrom(appSignInEnv.APP_ENVIRONMENT);
  const setting = `${environment}:${secret}`;
  if (loaded?.setting !== setting) loaded = { setting, signer: signerFrom(secret, environment) };
  return loaded.signer;
}

async function signerFrom(secret: string, environment: AppEnvironment): Promise<JwtSigner | null> {
  if (!secret) return null;
  const keys = await signingKeysFrom(secret, environment);
  if (typeof keys === "string") {
    console.error(`ID_TOKEN_SIGNING_KEYS can't be used: ${keys}`);
    return null;
  }
  const [signingKey] = keys;
  if (!signingKey) return null;
  return {
    publishedKeys: keys.map((key) => key.published),
    sign: async (type, claims) => signJwt(signingKey, type, claims),
    verify: async (token, type) => verifiedClaims(keys, token, type),
  };
}

/** The keys, or why they can't be used. Never the secret's text, which would put key material in the logs. */
async function signingKeysFrom(secret: string, environment: AppEnvironment): Promise<SigningKey[] | string> {
  let keySet: unknown;
  try {
    keySet = JSON.parse(secret);
  } catch {
    return "it isn't JSON";
  }
  const keys = typeof keySet === "object" && keySet !== null && "keys" in keySet ? keySet.keys : undefined;
  if (!Array.isArray(keys) || keys.length === 0) return "it isn't a JWK Set with keys";
  const imported: SigningKey[] = [];
  for (const jwk of keys) {
    const kid = typeof jwk === "object" && jwk !== null && "kid" in jwk ? jwk.kid : undefined;
    if (typeof kid !== "string" || !kid) return "a key has no kid";
    if (environment !== "development" && isExampleKey(kid)) return `${kid} is an example key from the repo`;
    if (imported.some((key) => key.published.kid === kid)) return `two keys are ${kid}`;
    // oxlint-disable-next-line no-await-in-loop -- a handful of keys, imported once per isolate
    const key = await importSigningKey(jwk as JsonWebKey, kid);
    if (!key) return `${kid} isn't a private P-256 key`;
    imported.push(key);
  }
  return imported;
}

async function importSigningKey(jwk: JsonWebKey, kid: string): Promise<SigningKey | null> {
  const { x, y, d } = jwk;
  if (jwk.kty !== "EC" || jwk.crv !== "P-256" || !x || !y || !d) return null;
  const algorithm = { name: "ECDSA", namedCurve: "P-256" };
  try {
    const [privateKey, publicKey] = await Promise.all([
      crypto.subtle.importKey("jwk", { kty: "EC", crv: "P-256", x, y, d }, algorithm, false, ["sign"]),
      crypto.subtle.importKey("jwk", { kty: "EC", crv: "P-256", x, y }, algorithm, false, ["verify"]),
    ]);
    return {
      privateKey,
      publicKey,
      published: { kty: "EC", crv: "P-256", x, y, kid, alg: SIGNING_ALGORITHM, use: "sig" },
    };
  } catch {
    return null;
  }
}

const ECDSA_SHA256 = { name: "ECDSA", hash: "SHA-256" };

async function signJwt(key: SigningKey, type: JwtType, claims: object): Promise<string> {
  const header = { alg: SIGNING_ALGORITHM, typ: type, kid: key.published.kid };
  const signingInput = `${base64UrlJson(header)}.${base64UrlJson(claims)}`;
  // Web Crypto's ECDSA signature is r and s side by side, exactly what JWS's ES256 asks for.
  const signature = await crypto.subtle.sign(ECDSA_SHA256, key.privateKey, new TextEncoder().encode(signingInput));
  return `${signingInput}.${base64Url(signature)}`;
}

async function verifiedClaims(
  keys: SigningKey[],
  token: string,
  type: JwtType,
): Promise<Record<string, unknown> | null> {
  const [encodedHeader = "", encodedClaims = "", encodedSignature = "", ...extra] = token.split(".");
  const header = jsonFromBase64Url(encodedHeader);
  const claims = jsonFromBase64Url(encodedClaims);
  const signature = bytesFromBase64Url(encodedSignature);
  if (extra.length > 0 || !header || !claims || !signature) return null;
  if (header.alg !== SIGNING_ALGORITHM || header.typ !== type) return null;
  const key = keys.find((each) => each.published.kid === header.kid);
  if (!key) return null;
  const signingInput = new TextEncoder().encode(`${encodedHeader}.${encodedClaims}`);
  try {
    return (await crypto.subtle.verify(ECDSA_SHA256, key.publicKey, signature, signingInput)) ? claims : null;
  } catch {
    // A signature of the wrong length, say: not ours, whichever way the runtime reports it.
    return null;
  }
}

function base64UrlJson(value: unknown): string {
  return base64Url(new TextEncoder().encode(JSON.stringify(value)));
}

function jsonFromBase64Url(text: string): Record<string, unknown> | null {
  const bytes = bytesFromBase64Url(text);
  if (!bytes) return null;
  try {
    const value: unknown = JSON.parse(new TextDecoder().decode(bytes));
    return typeof value === "object" && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}
