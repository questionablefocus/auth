import { type FakeIssuer, type FakeIssuerOptions } from "./fake-issuer.ts";
export interface RunningFakeIssuer extends FakeIssuer {
    close(): Promise<void>;
}
/** Starts the fake issuer on `http://localhost:<port>` (any free port for 0, the default). */
export declare function startFakeIssuer(options: Omit<FakeIssuerOptions, "issuer"> & {
    port?: number;
}): Promise<RunningFakeIssuer>;
