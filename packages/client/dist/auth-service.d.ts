/** Who's signed in. Key the app's data on `accountId` only, never on `email`, which can change. */
export interface Session {
    /** The account ID (the ID token's `sub`): the same in every Questionable Focus app, and never reused. */
    accountId: string;
    email: string;
    emailVerified: boolean;
    name: string | null;
    picture: string | null;
}
/** Why a sign-in couldn't finish. */
export type SignInProblem = 
/** The sign-in took too long or was already used, or started in another browser: start again. */
"expired"
/** The callback doesn't belong to the sign-in this browser started. */
 | "mismatched"
/** The auth service sent back an OAuth error instead of a code. */
 | "refused";
export declare class SignInError extends Error {
    readonly problem: SignInProblem;
    constructor(problem: SignInProblem, message: string);
}
/** A sign-in's own secrets, which the callback must match. */
export interface SignInSecrets {
    state: string;
    nonce: string;
    codeVerifier: string;
}
/** The person an ID token names, after every check, and the refresh token that came with it. */
export interface VerifiedTokens {
    session: Session;
    refreshToken: string;
}
export type RefreshOutcome = {
    outcome: "refreshed";
    tokens: VerifiedTokens;
}
/** The auth service refused it (`invalid_grant`). */
 | {
    outcome: "signed-out";
}
/** The auth service replaced the refresh token, but the new ID token couldn't be checked. */
 | {
    outcome: "unchecked";
    refreshToken: string;
}
/** The auth service couldn't be reached, or answered something else. */
 | {
    outcome: "unavailable";
};
export interface AuthServiceSettings {
    issuer: string;
    clientId: string;
    clientSecret: string;
    fetch: typeof fetch;
}
export declare function authService(settings: AuthServiceSettings): {
    authorizationUrl(redirectUri: string, secrets: SignInSecrets): Promise<string>;
    /**
     * Exchanges the callback's code, checking `state` first and the ID token's `nonce` after. Throws `SignInError` when
     * the sign-in can't finish, and other errors when the auth service can't be reached or answers wrongly.
     */
    exchangeCode(callback: URL, redirectUri: string, secrets: SignInSecrets): Promise<VerifiedTokens>;
    refresh(refreshToken: string): Promise<RefreshOutcome>;
    revoke(refreshToken: string): Promise<void>;
    signOutOfAllAppsUrl(postLogoutRedirectUri: string): string;
};
