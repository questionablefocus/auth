const encoder = new TextEncoder();
const decoder = new TextDecoder();
/** Changing what the cookies hold means changing this, so cookies in the old shape no longer open. */
const KEY_PURPOSE = "questionablefocus auth-client cookies v1";
/** An AES-GCM key for the app's cookies, derived from its secret, so the secret itself never encrypts anything. */
export async function cookieKey(secret) {
    const material = await crypto.subtle.importKey("raw", encoder.encode(secret), "HKDF", false, ["deriveKey"]);
    return crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt: new Uint8Array(), info: encoder.encode(KEY_PURPOSE) }, material, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}
/**
 * Encrypts `value` for the cookie `name`. The cookie's name is bound in, so one of the app's cookies can't be passed
 * off as another.
 */
export async function seal(key, name, value) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ciphertext = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: encoder.encode(name) }, key, encoder.encode(JSON.stringify(value)));
    return toBase64Url(new Uint8Array([...iv, ...new Uint8Array(ciphertext)]));
}
/** What `seal` encrypted for the cookie `name`, or null if it wasn't sealed with this key for this cookie. */
export async function unseal(key, name, sealed) {
    try {
        const bytes = fromBase64Url(sealed);
        const plaintext = await crypto.subtle.decrypt({ name: "AES-GCM", iv: bytes.slice(0, 12), additionalData: encoder.encode(name) }, key, bytes.slice(12));
        return JSON.parse(decoder.decode(plaintext));
    }
    catch {
        return null;
    }
}
/** A `__Host-` cookie: `HttpOnly`, `Secure`, `SameSite=Lax`, for the whole app. */
export function cookie(name, value, maxAgeSeconds) {
    return `${name}=${value}; Path=/; Max-Age=${maxAgeSeconds}; HttpOnly; Secure; SameSite=Lax`;
}
export function readCookie(request, name) {
    for (const pair of (request.headers.get("Cookie") ?? "").split(";")) {
        const [key, ...value] = pair.trim().split("=");
        if (key === name)
            return value.join("=");
    }
    return undefined;
}
function toBase64Url(bytes) {
    return btoa(String.fromCharCode(...bytes))
        .replaceAll("+", "-")
        .replaceAll("/", "_")
        .replace(/=+$/, "");
}
function fromBase64Url(text) {
    const binary = atob(text.replaceAll("-", "+").replaceAll("_", "/"));
    return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}
