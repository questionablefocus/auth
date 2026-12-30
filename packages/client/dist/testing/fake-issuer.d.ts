export interface FakeIssuerApp {
    clientId: string;
    clientSecret: string;
    /**
     * The app's callback URLs, matched exactly, as the auth service's registry does. "Sign out of all apps" may go back
     * to the home page (`/`) of any of them.
     */
    redirectUris: string[];
}
/** Someone the fake issuer signs in. */
export interface TestPerson {
    email: string;
    /** Defaults to a ULID-shaped ID made from the email, so the same person always gets the same account. */
    accountId?: string;
    name?: string;
    picture?: string;
    /** Defaults to true. */
    emailVerified?: boolean;
}
export interface FakeIssuerOptions {
    /**
     * The origin it's reached at, such as `http://localhost:4199`: the `issuer` the client is given. Only `localhost`,
     * loopback addresses and the reserved `.test`, `.localhost` and `.example` domains.
     */
    issuer: string;
    apps: FakeIssuerApp[];
    /** Who `/authorize` signs in, unless its `login_hint` names someone else (by email). Defaults to "Test Person". */
    person?: TestPerson;
}
export interface FakeIssuer {
    readonly issuer: string;
    fetch(request: Request): Promise<Response>;
    /** Ends every app session it has issued, for every browser and person. */
    signOutEverywhere(): void;
}
export declare function createFakeIssuer(options: FakeIssuerOptions): FakeIssuer;
