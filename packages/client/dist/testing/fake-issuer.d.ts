/**
 * A fake auth service for apps' tests, so they needn't run the real one and the WorkOS emulator. It serves the same
 * endpoints at the same paths (discovery, JWKS, `/authorize`, `/token`, `/revoke`, `/sign-out`), signs ID tokens with
 * a key it makes for itself, and signs in a test person without asking. A `fetch` handler of Web APIs only, so it runs
 * in Node (see `./node.ts`, for Playwright and Vitest's global setup) or in a Worker. Never deploy it: anyone can sign
 * in as anyone.
 */
export interface FakeIssuerApp {
    clientId: string;
    clientSecret: string;
    /** The app's callback URLs, matched exactly, as the auth service's registry does. */
    redirectUris: string[];
}
/** Someone the fake issuer signs in. */
export interface TestPerson {
    email: string;
    /** Defaults to a ULID-shaped ID made from the email, so the same person always gets the same account. */
    accountId?: string;
    name?: string | null;
    picture?: string | null;
    emailVerified?: boolean;
}
export interface FakeIssuerOptions {
    /** The origin it's reached at, such as `http://localhost:4199`: the `issuer` the client is given. */
    issuer: string;
    apps: FakeIssuerApp[];
    /** Who `/authorize` signs in, unless its `login_hint` names someone else (by email). */
    person?: TestPerson;
}
export interface FakeIssuer {
    readonly issuer: string;
    fetch(request: Request): Promise<Response>;
    /** Ends every session, as "Sign out of all apps" does: apps find out at their next refresh. */
    signOutEverywhere(): void;
}
export declare function createFakeIssuer(options: FakeIssuerOptions): FakeIssuer;
