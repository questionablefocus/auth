/** One of the app's encrypted cookies. */
export interface SealedCookie<T extends object> {
    /** The cookie's value; `unreadable` if it was tampered with, sealed with another secret, or has expired. */
    read(request: Request): Promise<T | "absent" | "unreadable">;
    /** A `Set-Cookie` header holding `value`, for the cookie's whole lifetime from now. */
    set(value: T): Promise<string>;
    /** A `Set-Cookie` header clearing the cookie. */
    readonly cleared: string;
}
/**
 * Makes the app's encrypted cookies: `__Host-`, `HttpOnly`, `Secure`, `SameSite=Lax`, AES-GCM under a key derived
 * (HKDF) from `secret`, with the cookie's name bound in, so one of the app's cookies can't be passed off as another.
 */
export declare function sealedCookies(secret: string): <T extends object>(name: string, maxAgeSeconds: number) => SealedCookie<T>;
/** The name of the cookie a `Set-Cookie` header sets. */
export declare function cookieNameOf(setCookie: string): string;
