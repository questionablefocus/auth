import { toBase64Url } from "../base64url.ts";

export interface SigningKey {
  privateKey: CryptoKey;
  publicJwk: JsonWebKey & { kid: string };
}

/** A new ES256 (P-256) key, as the auth service signs ID tokens with. */
export async function newSigningKey(): Promise<SigningKey> {
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const { kty, crv, x, y } = await crypto.subtle.exportKey("jwk", pair.publicKey);
  const kid = toBase64Url(crypto.getRandomValues(new Uint8Array(8)));
  return { privateKey: pair.privateKey, publicJwk: { kty, crv, x, y, alg: "ES256", use: "sig", kid } };
}

/** A JWT signed with `key`. Web Crypto's ECDSA signature is already JWS's `r‖s`. */
export async function signJwt(key: SigningKey, payload: Record<string, unknown>): Promise<string> {
  const header = { alg: "ES256", typ: "JWT", kid: key.publicJwk.kid };
  const signingInput = `${base64UrlJson(header)}.${base64UrlJson(payload)}`;
  const signature = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    key.privateKey,
    new TextEncoder().encode(signingInput),
  );
  return `${signingInput}.${toBase64Url(new Uint8Array(signature))}`;
}

function base64UrlJson(value: unknown): string {
  return toBase64Url(new TextEncoder().encode(JSON.stringify(value)));
}
