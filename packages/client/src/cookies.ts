const encoder = new TextEncoder();
const decoder = new TextDecoder();
/** Changing what the cookies hold means changing this, so cookies in the old shape no longer open. */
const KEY_PURPOSE = "questionablefocus auth-client cookies v1";

/** One of the app's encrypted cookies. */
export interface SealedCookie<T extends object> {
  /** The cookie's value; `unreadable` if it was tampered with, sealed with another secret, or has expired. */
  read(request: Request): Promise<T | "absent" | "unreadable">;
  /** A `Set-Cookie` header holding `value`, for the cookie's whole lifetime from now. */
  set(value: T): Promise<string>;
  /** A `Set-Cookie` header clearing the cookie. */
  readonly cleared: string;
}

interface Envelope<T> {
  value: T;
  /** Checked here too, not just by the browser's `Max-Age`. In milliseconds since the epoch. */
  expiresAt: number;
}

/**
 * Makes the app's encrypted cookies: `__Host-`, `HttpOnly`, `Secure`, `SameSite=Lax`, AES-GCM under a key derived
 * (HKDF) from `secret`, with the cookie's name bound in, so one of the app's cookies can't be passed off as another.
 */
export function sealedCookies(secret: string) {
  let key: Promise<CryptoKey> | undefined;
  const sealingKey = () => (key ??= cookieKey(secret));

  return function sealedCookie<T extends object>(name: string, maxAgeSeconds: number): SealedCookie<T> {
    return {
      async read(request) {
        const sealed = readCookie(request, name);
        if (sealed === undefined) return "absent";
        const envelope = await unseal<Envelope<T>>(await sealingKey(), name, sealed);
        return envelope && envelope.expiresAt > Date.now() ? envelope.value : "unreadable";
      },
      async set(value) {
        const envelope: Envelope<T> = { value, expiresAt: Date.now() + maxAgeSeconds * 1000 };
        return cookie(name, await seal(await sealingKey(), name, envelope), maxAgeSeconds);
      },
      cleared: cookie(name, "", 0),
    };
  };
}

/** The name of the cookie a `Set-Cookie` header sets. */
export function cookieNameOf(setCookie: string): string {
  return setCookie.slice(0, setCookie.indexOf("=")).trim();
}

async function cookieKey(secret: string): Promise<CryptoKey> {
  const material = await crypto.subtle.importKey("raw", encoder.encode(secret), "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(), info: encoder.encode(KEY_PURPOSE) },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

async function seal(key: CryptoKey, name: string, value: unknown): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: encoder.encode(name) },
    key,
    encoder.encode(JSON.stringify(value)),
  );
  return toBase64Url(new Uint8Array([...iv, ...new Uint8Array(ciphertext)]));
}

/** What `seal` sealed for the cookie `name` with this key, or null for anything else. */
async function unseal<T>(key: CryptoKey, name: string, sealed: string): Promise<T | null> {
  try {
    const bytes = fromBase64Url(sealed);
    const plaintext = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: bytes.slice(0, 12), additionalData: encoder.encode(name) },
      key,
      bytes.slice(12),
    );
    return JSON.parse(decoder.decode(plaintext)) as T;
  } catch {
    return null;
  }
}

function cookie(name: string, value: string, maxAgeSeconds: number): string {
  return `${name}=${value}; Path=/; Max-Age=${maxAgeSeconds}; HttpOnly; Secure; SameSite=Lax`;
}

function readCookie(request: Request, name: string): string | undefined {
  for (const pair of (request.headers.get("Cookie") ?? "").split(";")) {
    const [key, ...value] = pair.trim().split("=");
    if (key === name) return value.join("=");
  }
  return undefined;
}

function toBase64Url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}

function fromBase64Url(text: string): Uint8Array {
  const binary = atob(text.replaceAll("-", "+").replaceAll("_", "/"));
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}
