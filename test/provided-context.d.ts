// Importing makes this file a module, so the declaration below adds to Vitest's types rather than replacing them.
// oxlint-disable-next-line import/no-unassigned-import
import "vitest";

declare module "vitest" {
  export interface ProvidedContext {
    /** Where the WorkOS emulator listens (test/global-setup.ts). vitest.config.ts binds it to the Worker as `WORKOS_API_URL`. */
    workosEmulatorUrl: string;
    /** Where the testing kit's fake issuer listens (test/fake-issuer-setup.ts). */
    fakeIssuerUrl: string;
    /** Each rate limit's requests a minute in the Worker tests, lower than production's (vitest.config.ts). */
    rateLimits: { signInRequests: number; appServerRequests: number };
  }
}
