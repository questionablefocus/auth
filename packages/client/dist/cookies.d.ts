/** An AES-GCM key for the app's cookies, derived from its secret, so the secret itself never encrypts anything. */
export declare function cookieKey(secret: string): Promise<CryptoKey>;
/**
 * Encrypts `value` for the cookie `name`. The cookie's name is bound in, so one of the app's cookies can't be passed
 * off as another.
 */
export declare function seal(key: CryptoKey, name: string, value: unknown): Promise<string>;
/** What `seal` encrypted for the cookie `name`, or null if it wasn't sealed with this key for this cookie. */
export declare function unseal<T>(key: CryptoKey, name: string, sealed: string): Promise<T | null>;
/** A `__Host-` cookie: `HttpOnly`, `Secure`, `SameSite=Lax`, for the whole app. */
export declare function cookie(name: string, value: string, maxAgeSeconds: number): string;
export declare function readCookie(request: Request, name: string): string | undefined;
