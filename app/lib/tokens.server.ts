const TOKEN_BYTES = 32;
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

/** A new unguessable token: 256 random bits, base64url without padding (43 characters). */
export function newToken(): string {
  return base64Url(crypto.getRandomValues(new Uint8Array(TOKEN_BYTES)));
}

/** Bytes as base64url without padding, as tokens, PKCE and JWTs write them. */
export function base64Url(bytes: ArrayBuffer | Uint8Array): string {
  return btoa(String.fromCharCode(...new Uint8Array(bytes)))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}

/** The bytes base64url text stands for, or null if it isn't base64url. */
export function bytesFromBase64Url(text: string): Uint8Array<ArrayBuffer> | null {
  if (!/^[A-Za-z0-9_-]*$/.test(text)) return null;
  try {
    const binary = atob(text.replaceAll("-", "+").replaceAll("_", "/"));
    return Uint8Array.from(binary, (character) => character.charCodeAt(0));
  } catch {
    return null;
  }
}

export function isWellFormedToken(value: string | undefined): value is string {
  return value !== undefined && TOKEN_PATTERN.test(value);
}

/** How tokens, codes and session IDs are stored: the hex SHA-256 of the value, never the value itself. */
export async function sha256Hex(value: string): Promise<string> {
  return Array.from(new Uint8Array(await sha256(value)), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * Compares two secrets (tokens, client secrets, PKCE challenges) in constant time. Comparing their SHA-256 digests
 * makes the lengths equal, so the time taken says nothing about the expected value.
 */
export async function tokensMatch(expected: string, actual: string): Promise<boolean> {
  const [expectedDigest, actualDigest] = await Promise.all([sha256(expected), sha256(actual)]);
  const expectedBytes = new Uint8Array(expectedDigest);
  const actualBytes = new Uint8Array(actualDigest);
  // Every byte is compared, whatever differs first.
  let difference = 0;
  for (const [index, byte] of expectedBytes.entries()) difference |= byte ^ (actualBytes[index] ?? 0);
  return difference === 0;
}

async function sha256(value: string): Promise<ArrayBuffer> {
  return crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
}

/**
 * `plaintext` encrypted (AES-GCM) under a key derived (HKDF) from `token`, so only someone holding the token can read
 * it back (`unsealWithToken`). Each token's key seals one value.
 */
export async function sealWithToken(plaintext: string, token: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    await keyFromToken(token),
    new TextEncoder().encode(plaintext),
  );
  return `${base64Url(iv)}.${base64Url(ciphertext)}`;
}

/** What `sealWithToken` sealed with `token`, or null if it wasn't sealed with this token. */
export async function unsealWithToken(sealed: string, token: string): Promise<string | null> {
  const [iv, ciphertext] = sealed.split(".").map((part) => bytesFromBase64Url(part));
  if (!iv || !ciphertext) return null;
  try {
    return new TextDecoder().decode(
      await crypto.subtle.decrypt({ name: "AES-GCM", iv }, await keyFromToken(token), ciphertext),
    );
  } catch {
    return null;
  }
}

async function keyFromToken(token: string): Promise<CryptoKey> {
  const material = await crypto.subtle.importKey("raw", new TextEncoder().encode(token), "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(), info: new TextEncoder().encode("sealed with token") },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}
