export interface SigningKey {
    privateKey: CryptoKey;
    publicJwk: JsonWebKey & {
        kid: string;
    };
}
/** A new ES256 (P-256) key, as the auth service signs ID tokens with. */
export declare function newSigningKey(): Promise<SigningKey>;
/** A JWT signed with `key`. Web Crypto's ECDSA signature is already JWS's `r‖s`. */
export declare function signJwt(key: SigningKey, payload: Record<string, unknown>): Promise<string>;
