import { type FakeIssuer, type FakeIssuerOptions } from "./fake-issuer.ts";
export interface StartFakeIssuerOptions extends Omit<FakeIssuerOptions, "issuer"> {
    /** Defaults to 0: any free port. */
    port?: number;
}
export interface RunningFakeIssuer extends FakeIssuer {
    close(): Promise<void>;
}
/**
 * Starts the fake issuer on `http://localhost:<port>`, listening on both loopback addresses (`127.0.0.1` and, where
 * there is one, `::1`), as `localhost` may mean either.
 */
export declare function startFakeIssuer(options: StartFakeIssuerOptions): Promise<RunningFakeIssuer>;
