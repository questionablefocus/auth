const encoder = new TextEncoder();
const decoder = new TextDecoder();
/** Changing what the cookies hold means changing this, so cookies in the old shape no longer open. */
const KEY_PURPOSE = "questionablefocus auth-client cookies v1";
/**
 * Makes the app's encrypted cookies: `__Host-`, `HttpOnly`, `Secure`, `SameSite=Lax`, AES-GCM under a key derived
 * (HKDF) from `secret`, with the cookie's name bound in, so one of the app's cookies can't be passed off as another.
 */
export function sealedCookies(secret) {
    let key;
    const sealingKey = () => (key ??= cookieKey(secret));
    return function sealedCookie(name, maxAgeSeconds) {
        return {
            async read(request) {
                const sealed = readCookie(request, name);
                if (sealed === undefined)
                    return "absent";
                const envelope = await unseal(await sealingKey(), name, sealed);
                return envelope && envelope.expiresAt > Date.now() ? envelope.value : "unreadable";
            },
            async set(value) {
                const envelope = { value, expiresAt: Date.now() + maxAgeSeconds * 1000 };
                return cookie(name, await seal(await sealingKey(), name, envelope), maxAgeSeconds);
            },
            cleared: cookie(name, "", 0),
        };
    };
}
/** The name of the cookie a `Set-Cookie` header sets. */
export function cookieNameOf(setCookie) {
    return setCookie.slice(0, setCookie.indexOf("=")).trim();
}
async function cookieKey(secret) {
    const material = await crypto.subtle.importKey("raw", encoder.encode(secret), "HKDF", false, ["deriveKey"]);
    return crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt: new Uint8Array(), info: encoder.encode(KEY_PURPOSE) }, material, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}
async function seal(key, name, value) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ciphertext = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: encoder.encode(name) }, key, encoder.encode(JSON.stringify(value)));
    return toBase64Url(new Uint8Array([...iv, ...new Uint8Array(ciphertext)]));
}
/** What `seal` sealed for the cookie `name` with this key, or null for anything else. */
async function unseal(key, name, sealed) {
    try {
        const bytes = fromBase64Url(sealed);
        const plaintext = await crypto.subtle.decrypt({ name: "AES-GCM", iv: bytes.slice(0, 12), additionalData: encoder.encode(name) }, key, bytes.slice(12));
        return JSON.parse(decoder.decode(plaintext));
    }
    catch {
        return null;
    }
}
function cookie(name, value, maxAgeSeconds) {
    return `${name}=${value}; Path=/; Max-Age=${maxAgeSeconds}; HttpOnly; Secure; SameSite=Lax`;
}
function readCookie(request, name) {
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
