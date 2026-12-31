import { env } from "cloudflare:workers";

import { appEnvironmentFrom, type AppEnvironment } from "~/apps";

import { base64Url, base64UrlJson, bytesFromBase64Url, jsonFromBase64Url, sha256Hex } from "./tokens.server";

export const SIGNING_ALGORITHM = "ES256";
const ES256_SIGNATURE_BYTES = 64;
const textEncoder = new TextEncoder();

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
  sign(type: JwtType, claims: Record<string, unknown>): Promise<string>;
  /** The claims of a JWT of `type` signed with any of the keys, or null. Checks only the signature and type. */
  verify(token: string, type: JwtType): Promise<Record<string, unknown> | null>;
}

interface SigningKey {
  privateKey: CryptoKey;
  publicKey: CryptoKey;
  published: PublishedKey;
}

/** Public coordinates of the keys checked into this public repo (`.dev.vars.example`, `vitest.config.ts`). */
const EXAMPLE_PUBLIC_COORDINATES = new Set([
  "7Dsmgd3BScMgf6VMmtwqhq48TIOzcWlWWiqW7tjJcF0:Dn-6tnNORUX687IV93GsfJeS_dbCVjFn__MJNN3SyoY",
  "AeJGeuKiFEdxbntpKDD2goYhh7diX-nB9Pu5qvK79uc:QePD5LbNXPDYiEC2uHPC5r-XtzIKp7PXpifSd4es7t4",
  "gtJvtMLO2vm41ypc3lJ2HVbHinVBflPlzXjbPj2doHQ:auIqe6xu5AhAb8ANmqBP4uP_e9Z7VaJJWbE1WNBqCo0",
]);

/** Keys anyone can read in this public repo (`.dev.vars.example`, `vitest.config.ts`): development only. */
function isExampleKey(kid: string, x: unknown, y: unknown): boolean {
  if (kid === "local-development" || kid.startsWith("test-")) return true;
  return typeof x === "string" && typeof y === "string" && EXAMPLE_PUBLIC_COORDINATES.has(`${x}:${y}`);
}

let loaded: { digest: string; signer: Promise<JwtSigner | null> } | undefined;

/**
 * The signer for `ID_TOKEN_SIGNING_KEYS`: a JWK Set of private P-256 keys, each with a unique `kid`. The first signs;
 * all are published, so a new key can be published before it signs and an old one kept until its tokens expire. Null
 * while the secret isn't set or can't be used, which is logged without the secret. Loaded once
 * per isolate for each value of the secret.
 */
export async function jwtSigner(): Promise<JwtSigner | null> {
  const secret = env.ID_TOKEN_SIGNING_KEYS || "";
  const environment = appEnvironmentFrom(env.APP_ENVIRONMENT);
  const digest = await sha256Hex(`${environment}:${secret}`);
  if (loaded?.digest !== digest) {
    const signer = signerFrom(secret, environment).catch((error) => {
      if (loaded?.digest === digest) loaded = undefined;
      throw error;
    });
    loaded = { digest, signer };
  }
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
  const keys = isJsonObject(keySet) ? keySet.keys : undefined;
  if (!Array.isArray(keys) || keys.length === 0) return "it isn't a JWK Set with keys";
  const imported: SigningKey[] = [];
  for (const jwk of keys) {
    if (!isJsonObject(jwk)) return "a key isn't an object";
    const kid = jwk.kid;
    if (typeof kid !== "string" || !kid) return "a key has no kid";
    if (environment !== "development" && isExampleKey(kid, jwk.x, jwk.y)) {
      return `${kid} is an example key from the repo`;
    }
    if (imported.some((key) => key.published.kid === kid)) return `two keys are ${kid}`;
    // oxlint-disable-next-line no-await-in-loop -- a handful of keys, imported once per isolate
    const key = await importSigningKey(jwk, kid);
    if (!key) return `${kid} isn't a private P-256 key`;
    imported.push(key);
  }
  return imported;
}

async function importSigningKey(jwk: Record<string, unknown>, kid: string): Promise<SigningKey | null> {
  const { kty, crv, x, y, d, alg, use } = jwk;
  if (kty !== "EC" || crv !== "P-256") return null;
  if (alg !== undefined && alg !== SIGNING_ALGORITHM) return null;
  if (use !== undefined && use !== "sig") return null;
  if (typeof x !== "string" || !x || typeof y !== "string" || !y || typeof d !== "string" || !d) return null;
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

async function signJwt(key: SigningKey, type: JwtType, claims: Record<string, unknown>): Promise<string> {
  const header = { alg: SIGNING_ALGORITHM, typ: type, kid: key.published.kid };
  const signingInput = `${base64UrlJson(header)}.${base64UrlJson(claims)}`;
  // Web Crypto's ECDSA signature is r and s side by side, exactly what JWS's ES256 asks for.
  const signature = await crypto.subtle.sign(ECDSA_SHA256, key.privateKey, textEncoder.encode(signingInput));
  return `${signingInput}.${base64Url(signature)}`;
}

async function verifiedClaims(
  keys: SigningKey[],
  token: string,
  type: JwtType,
): Promise<Record<string, unknown> | null> {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [encodedHeader, encodedClaims, encodedSignature] = parts;
  if (!encodedHeader || !encodedClaims || !encodedSignature) return null;
  const header = jsonObjectFromBase64Url(encodedHeader);
  if (!header || header.alg !== SIGNING_ALGORITHM || header.typ !== type || header.crit !== undefined) return null;
  const key = typeof header.kid === "string" ? keys.find((each) => each.published.kid === header.kid) : undefined;
  if (!key) return null;
  const signature = bytesFromBase64Url(encodedSignature);
  if (!signature || signature.byteLength !== ES256_SIGNATURE_BYTES) return null;
  const signingInput = textEncoder.encode(`${encodedHeader}.${encodedClaims}`);
  try {
    if (!(await crypto.subtle.verify(ECDSA_SHA256, key.publicKey, signature, signingInput))) return null;
  } catch {
    return null;
  }
  return jsonObjectFromBase64Url(encodedClaims);
}

function jsonObjectFromBase64Url(text: string): Record<string, unknown> | null {
  const value = jsonFromBase64Url(text);
  return isJsonObject(value) ? value : null;
}

function isJsonObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
